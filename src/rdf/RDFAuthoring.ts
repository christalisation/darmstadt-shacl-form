import { BlankNode, DataFactory, NamedNode, Quad, Store } from 'n3'
import { Term } from '@rdfjs/types'
import { RDF_PREDICATE_TYPE } from '../shacl/namespace'
import { termKey } from './term'

/**
 * RDF authoring engine: owns the output data graph and the resources in it.
 *
 * It is independent of the DOM and of SHACL. The form hands it finished
 * descriptions of resources (identifier, the shape they were authored with, the
 * predicates that shape manages, their triples) and asks questions about the
 * graph (which resources exist, who references whom, what a deletion removes).
 * Target architecture, ARCHITECTURE.md section 13: rdf/RDFAuthoring.ts.
 *
 * Vocabulary:
 * - a *resource* is an RDF node described in the graph, an instance of a shape;
 * - a *root* resource is an instance in its own right (listed to the user);
 * - a nested resource is *owned* by the resource it was authored inside, and is
 *   deleted with it unless something else still refers to it.
 */

export type ResourceId = NamedNode | BlankNode

export interface ResourceRecord {
    id: ResourceId
    /** Shape the resource was authored or loaded with; undefined while no shape claims it. */
    shape?: Term
    root: boolean
    owner?: ResourceId
}

/** A resource as authored in the form, ready to be written into the graph. */
export interface ResourceDraft {
    id: ResourceId
    shape: Term
    owner?: ResourceId
    /**
     * Predicates the form manages for this resource. They are replaced on save;
     * every other triple of the resource (data the shape does not describe) is kept.
     */
    managedPredicates: Term[]
    /** Outgoing triples of this resource as authored. */
    quads: Quad[]
}

export interface ResourceFilter {
    root?: boolean
    shape?: Term
    /** Keep only resources typed with this class in the graph. */
    class?: Term
}

export interface AllocateIdOptions {
    /** IRI when true (namespace + label), blank node otherwise. */
    iri: boolean
    namespace?: string
    /** Extra identifiers the caller already uses, e.g. resources of an unsaved draft. */
    isTaken?: (id: ResourceId) => boolean
}

export interface DeleteOptions {
    /** Also delete the nested resources only this resource uses. Default: true. */
    cascade?: boolean
}

export interface DeleteResult {
    /** Resources removed from the graph, the requested one first. */
    removed: ResourceId[]
    /** Triples of other resources that pointed at a removed resource; they were removed too. */
    unlinked: Quad[]
}

export class RDFAuthoring {
    private readonly records = new Map<string, ResourceRecord>()
    private readonly listeners = new Set<() => void>()

    constructor(
        public readonly store: Store = new Store(),
        /** Graph the authored triples are written to; the default graph when omitted. */
        private readonly graph?: NamedNode,
    ) {}

    // ------------------------------------------------------------ identity

    /** Allocates an identifier that nothing in the graph, the registry or the caller's draft uses. */
    allocateId(label: string, options: AllocateIdOptions): ResourceId {
        const base = RDFAuthoring.slug(label)
        const namespace = options.namespace || 'urn:shacl-form:'
        for (let index = 1; ; index++) {
            const candidate = `${base}-${index}`
            const id: ResourceId = options.iri
                ? DataFactory.namedNode(namespace + candidate)
                : DataFactory.blankNode(candidate)
            if (!this.isUsed(id) && !options.isTaken?.(id)) {
                return id
            }
        }
    }

    /** True when the identifier is neither registered nor used as subject or object in the graph. */
    isUsed(id: ResourceId): boolean {
        return this.records.has(termKey(id)) ||
            this.store.countQuads(id, null, null, null) > 0 ||
            this.store.countQuads(null, null, id, null) > 0
    }

    /** Changes the identifier of a resource everywhere in the graph. Returns false when the new one is taken. */
    rename(oldId: ResourceId, newId: ResourceId): boolean {
        if (oldId.equals(newId)) {
            return true
        }
        if (this.isUsed(newId)) {
            return false
        }
        for (const quad of this.store.getQuads(oldId, null, null, null)) {
            this.store.delete(quad)
            this.store.addQuad(newId, quad.predicate, quad.object, quad.graph)
        }
        for (const quad of this.store.getQuads(null, null, oldId, null)) {
            this.store.delete(quad)
            this.store.addQuad(quad.subject, quad.predicate, newId, quad.graph)
        }
        const record = this.records.get(termKey(oldId))
        if (record) {
            this.records.delete(termKey(oldId))
            this.records.set(termKey(newId), { ...record, id: newId })
        }
        for (const other of this.records.values()) {
            if (other.owner?.equals(oldId)) {
                other.owner = newId
            }
        }
        this.notify()
        return true
    }

    // ------------------------------------------------------------ loading

    /** Adds existing data to the graph, e.g. the data graph given to the form. */
    loadExisting(quads: Quad[]): void {
        for (const quad of quads) {
            this.store.addQuad(quad.subject, quad.predicate, quad.object, this.targetGraph())
        }
        this.notify()
    }

    /** Records which shape describes an existing resource. */
    bind(id: ResourceId, shape: Term, options: { root?: boolean, owner?: ResourceId } = {}): void {
        const key = termKey(id)
        const previous = this.records.get(key)
        this.records.set(key, {
            id,
            shape,
            root: options.root ?? previous?.root ?? false,
            owner: options.owner ?? previous?.owner,
        })
        this.notify()
    }

    get(id: ResourceId): ResourceRecord | undefined {
        return this.records.get(termKey(id))
    }

    /** True when `id` is `root` itself or a nested resource that `root` owns, directly or through other owned resources. */
    isWithin(id: ResourceId, root: ResourceId): boolean {
        return id.equals(root) || this.ownedBy(root).some(record => record.id.equals(id))
    }

    /** Subjects present in the graph that no shape has claimed (kept untouched, exported as they are). */
    unboundSubjects(): ResourceId[] {
        const subjects = new Map<string, ResourceId>()
        for (const quad of this.store.getQuads(null, null, null, null)) {
            if ((quad.subject.termType === 'NamedNode' || quad.subject.termType === 'BlankNode') && !this.records.get(termKey(quad.subject))?.shape) {
                subjects.set(termKey(quad.subject), quad.subject as ResourceId)
            }
        }
        return [...subjects.values()]
    }

    // ------------------------------------------------------------ writing

    /**
     * Writes an authored resource and the nested resources it owns.
     *
     * For each draft the managed predicates are replaced by the authored triples,
     * all other triples are kept. Nested resources that this root owned before
     * and that the draft no longer contains are removed, or merely released when
     * another resource still refers to them.
     */
    save(root: ResourceId, drafts: ResourceDraft[]): void {
        const present = new Set(drafts.map(draft => termKey(draft.id)))
        const dropped = this.ownedBy(root).filter(record => !present.has(termKey(record.id)))

        for (const draft of drafts) {
            const managed = new Set(draft.managedPredicates.map(termKey))
            for (const quad of this.store.getQuads(draft.id, null, null, null)) {
                if (managed.has(termKey(quad.predicate))) {
                    this.store.delete(quad)
                }
            }
            for (const quad of draft.quads) {
                this.store.addQuad(quad.subject, quad.predicate, quad.object, this.targetGraph())
            }
            this.records.set(termKey(draft.id), {
                id: draft.id,
                shape: draft.shape,
                root: draft.id.equals(root),
                owner: draft.owner,
            })
        }

        for (const record of dropped) {
            // deleting an earlier dropped resource may already have taken this one along
            this.releaseOrDelete(record.id)
        }
        this.notify()
    }

    /** Triples of other resources that point at this one and would be removed by a deletion; nothing is changed. */
    referencesTo(id: ResourceId, options: DeleteOptions = {}): Quad[] {
        const doomed = this.doomedBy(id, options)
        return this.store.getQuads(null, null, id, null).filter(quad => !doomed.has(termKey(quad.subject)))
    }

    /** Nested resources a cascading deletion of `id` would remove along with it (`id` itself is not included). */
    dependentsOf(id: ResourceId): ResourceId[] {
        const doomed = this.removableWith(id)
        return [...this.records.values()].filter(record => !record.id.equals(id) && doomed.has(termKey(record.id))).map(record => record.id)
    }

    /**
     * Deletes a resource and every triple of other resources that pointed at a
     * deleted resource. With `cascade` (the default) the nested resources only it
     * uses go too. Without it they stay in the graph, released: no link dangles,
     * but they are no longer reachable from the deleted resource.
     */
    deleteResource(id: ResourceId, options: DeleteOptions = {}): DeleteResult {
        const doomed = this.doomedBy(id, options)
        const removed: ResourceId[] = [id]
        const unlinked: Quad[] = []

        for (const [key, record] of this.records) {
            if (key !== termKey(id) && doomed.has(key)) {
                removed.push(record.id)
            }
        }
        for (const resource of removed) {
            for (const quad of this.store.getQuads(null, null, resource, null)) {
                if (!doomed.has(termKey(quad.subject))) {
                    unlinked.push(quad)
                }
            }
        }
        for (const resource of removed) {
            this.store.removeQuads(this.store.getQuads(resource, null, null, null))
        }
        this.store.removeQuads(unlinked)
        for (const resource of removed) {
            this.records.delete(termKey(resource))
        }
        // Resources that were owned by a removed one but are still referenced elsewhere stay, released.
        for (const record of this.records.values()) {
            if (record.owner && doomed.has(termKey(record.owner))) {
                record.owner = undefined
            }
        }
        this.notify()
        return { removed, unlinked }
    }

    // ------------------------------------------------------------ reading

    list(filter: ResourceFilter = {}): ResourceRecord[] {
        return [...this.records.values()].filter(record =>
            (filter.root === undefined || record.root === filter.root) &&
            (!filter.shape || (record.shape !== undefined && termKey(record.shape) === termKey(filter.shape))) &&
            (!filter.class || this.store.countQuads(record.id, RDF_PREDICATE_TYPE, filter.class, null) > 0)
        )
    }

    /** Copy of the graph without a resource and the nested resources it owns, for validating while that resource is being edited. */
    datasetWithout(id: ResourceId): Store {
        const hidden = new Set([termKey(id), ...this.ownedBy(id).map(record => termKey(record.id))])
        return new Store(this.store.getQuads(null, null, null, null).filter(quad => !hidden.has(termKey(quad.subject))))
    }

    /** Independent copy (graph and registry, not the subscribers), to preview a save without changing anything. */
    clone(): RDFAuthoring {
        const copy = new RDFAuthoring(new Store(this.store.getQuads(null, null, null, null)), this.graph)
        for (const [key, record] of this.records) {
            copy.records.set(key, { ...record })
        }
        return copy
    }

    /** Copy of the whole graph. */
    serialize(): Store {
        return new Store(this.store.getQuads(null, null, null, null))
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
    }

    // ------------------------------------------------------------ internals

    /** Resources owned by `id`, directly or through other owned resources. */
    private ownedBy(id: ResourceId): ResourceRecord[] {
        return [...this.records.values()].filter(record => {
            const seen = new Set<string>()
            let owner = record.owner
            while (owner && !seen.has(termKey(owner))) {
                if (owner.equals(id)) {
                    return true
                }
                seen.add(termKey(owner))
                owner = this.records.get(termKey(owner))?.owner
            }
            return false
        })
    }

    /**
     * The resource plus the owned resources that only it (and each other) refer
     * to. Owned resources with a reference from outside survive a deletion.
     */
    private removableWith(id: ResourceId): Set<string> {
        const doomed = new Set<string>([termKey(id)])
        const owned = this.ownedBy(id)
        let changed = true
        while (changed) {
            changed = false
            for (const record of owned) {
                const key = termKey(record.id)
                if (doomed.has(key)) {
                    continue
                }
                const reachableOnlyFromDoomed = this.store.getQuads(null, null, record.id, null)
                    .every(quad => doomed.has(termKey(quad.subject)))
                const ownerDoomed = record.owner !== undefined && doomed.has(termKey(record.owner))
                if (ownerDoomed && reachableOnlyFromDoomed) {
                    doomed.add(key)
                    changed = true
                }
            }
        }
        return doomed
    }

    private doomedBy(id: ResourceId, options: DeleteOptions): Set<string> {
        return options.cascade === false ? new Set([termKey(id)]) : this.removableWith(id)
    }

    private releaseOrDelete(id: ResourceId): void {
        const record = this.records.get(termKey(id))
        if (!record) {
            return
        }
        const referenced = this.store.getQuads(null, null, id, null).length > 0
        if (referenced) {
            record.owner = undefined
        } else {
            this.deleteResource(id)
        }
    }

    private targetGraph() {
        return this.graph || DataFactory.defaultGraph()
    }

    private notify(): void {
        for (const listener of this.listeners) {
            listener()
        }
    }

    /** Readable identifier base derived from a shape label or IRI. */
    static slug(label: string): string {
        const local = label.split(/[\/#]/).filter(Boolean).pop() || label
        return local
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'node'
    }
}
