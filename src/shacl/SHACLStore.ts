import { BlankNode as N3BlankNode, NamedNode as N3NamedNode, Quad, Store, Term as N3Term } from 'n3'
import { NamedNode, Term } from '@rdfjs/types'
import { PREFIX_FOAF, PREFIX_RDF, PREFIX_RDFS, PREFIX_SHACL, PREFIX_SKOS, RDF_PREDICATE_TYPE, SHACL_OBJECT_NODE_SHAPE, SHACL_PREDICATE_NODE, SHACL_PREDICATE_PROPERTY, SHACL_PREDICATE_TARGET_CLASS } from './namespace'
import { RdfReader, termKey } from '../rdf'
import { ShaclNodeShape, ShaclPropertyShape } from './model'
import { ShaclParser } from './parser'
import { ShaclPathParser } from './path-parser'
import { ShaclPath } from './path'
import { RDFS_VOCAB } from './namespace'

export type NodeShapeTerm = N3NamedNode | N3BlankNode

/**
 * The SHACL shapes graph: an N3 store enriched with the operations the form needs.
 *
 * It answers questions about shapes (which node shapes exist, what a class is
 * described by, what the label of a shape is) and reads RDF lists. It has no
 * dependency on the DOM or on form generation.
 *
 * Derived data is kept to a minimum. The only indexes (`lists`, `propertyGroupIds`)
 * are built on first read and dropped whenever a quad is added or removed:
 * every mutation of an N3 store goes through `addQuad` or `removeQuad`, so
 * overriding those two is enough to keep the indexes consistent.
 */
export class SHACLStore extends Store {
    private listsIndex: Record<string, Term[]> | undefined
    private groupIdsIndex: string[] | undefined
    private readonly nodeShapes = new Map<string, ShaclNodeShape>()
    private readonly propertyShapes = new Map<string, ShaclPropertyShape>()

    // ---- Derived data and its lifecycle ----

    // The overrides run while the N3 constructor loads the initial quads, before
    // the fields above are initialised: they only reset what they find.
    override addQuad(...args: Parameters<Store['addQuad']>): ReturnType<Store['addQuad']> {
        this.dropDerivedData()
        return super.addQuad(...args)
    }

    override removeQuad(...args: Parameters<Store['removeQuad']>): ReturnType<Store['removeQuad']> {
        this.dropDerivedData()
        return super.removeQuad(...args)
    }

    // Transitional (removed when the parsers are folded into this class): the readers are
    // created on demand, because a field holding an object that points back to the store
    // makes the store a circular structure (JSON.stringify of a validation report fails).
    private get pathParser(): ShaclPathParser {
        return new ShaclPathParser(new RdfReader(this))
    }

    private get parser(): ShaclParser {
        return new ShaclParser(new RdfReader(this), this.pathParser)
    }

    private dropDerivedData(): void {
        this.listsIndex = undefined
        this.groupIdsIndex = undefined
        this.nodeShapes?.clear()
        this.propertyShapes?.clear()
    }

    // ---- 1. Discovery and queries ----

    get propertyGroupIds(): string[] {
        if (!this.groupIdsIndex) {
            const ids: string[] = []
            this.forSubjects(subject => {
                ids.push(subject.id)
            }, RDF_PREDICATE_TYPE, `${PREFIX_SHACL}PropertyGroup`, null)
            this.groupIdsIndex = ids
        }
        return this.groupIdsIndex
    }

    getNodeShapeSubjects(): NodeShapeTerm[] {
        return this.getQuads(null, RDF_PREDICATE_TYPE, SHACL_OBJECT_NODE_SHAPE, null)
            .map(quad => quad.subject)
            .filter((subject): subject is NodeShapeTerm =>
                this.isNodeShapeTerm(subject) &&
                !this.isPropertyShape(subject)
            )
    }

    isNodeShape(term: Term): term is NodeShapeTerm {
        return this.isNodeShapeTerm(term) &&
            !this.isPropertyShape(term) &&
            this.countQuads(term, RDF_PREDICATE_TYPE, SHACL_OBJECT_NODE_SHAPE, null) > 0
    }

    getPropertyShapes(nodeShape: Term): N3Term[] {
        return this.getObjects(nodeShape, SHACL_PREDICATE_PROPERTY, null)
    }

    getTargetClasses(nodeShape: Term): NamedNode[] {
        const semanticShape = this.getNodeShape(nodeShape)
        if (semanticShape) {
            return semanticShape.targets.flatMap(target => target.kind === 'class' ? [target.class as NamedNode] : [])
        }

        return this.getObjects(nodeShape, SHACL_PREDICATE_TARGET_CLASS, null)
            .flatMap(term => term.termType === 'NamedNode' ? [term as unknown as NamedNode] : [])
    }

    getGroup(propertyShape: Term): N3Term | undefined {
        return this.getObjects(propertyShape, `${PREFIX_SHACL}group`, null)[0]
    }

    /** The label of a shape or resource in the first matching language: sh:name, skos:prefLabel, rdfs:label, foaf:name. */
    getLabel(subject: Term, languages: string[]): string {
        const quads = this.getQuads(subject, null, null, null)
        return this.findObjectValueByPredicate(quads, 'name', PREFIX_SHACL, languages) ||
            this.findObjectValueByPredicate(quads, 'prefLabel', PREFIX_SKOS, languages) ||
            this.findObjectValueByPredicate(quads, 'label', PREFIX_RDFS, languages) ||
            this.findObjectValueByPredicate(quads, 'name', PREFIX_FOAF, languages)
    }

    getPath(propertyShape: Term): ShaclPath | undefined {
        const pathTerm = this.getObjects(propertyShape, `${PREFIX_SHACL}path`, null)[0]
        if (!pathTerm) {
            return undefined
        }
        try {
            return this.pathParser.parse(pathTerm)
        } catch (error) {
            console.warn(error)
            return undefined
        }
    }

    /**
     * Finds the node shape that describes instances of a class.
     *
     * Several shapes may target the same class, typically a "properties" shape
     * that an outer shape composes with sh:and or node-level sh:node. The outer
     * shape is the complete description, so shapes composed by another candidate
     * are dropped; the document order only decides between unrelated candidates.
     */
    findNodeShapeByTargetClass(targetClass: NamedNode): Term | undefined {
        const candidates = this.uniqueTerms(
            this.getSubjects(SHACL_PREDICATE_TARGET_CLASS, targetClass, null)
                .filter(subject => this.canResolveNodeShape(subject))
        )
        if (candidates.length <= 1) {
            return candidates[0]
        }

        const composed = new Set<string>()
        for (const candidate of candidates) {
            for (const constraint of this.getNodeShape(candidate)?.constraints || []) {
                if (constraint.kind === 'and') {
                    constraint.shapes.forEach(shape => composed.add(termKey(shape)))
                } else if (constraint.kind === 'node') {
                    composed.add(termKey(constraint.shape))
                }
            }
        }
        return candidates.find(candidate => !composed.has(termKey(candidate))) || candidates[0]
    }

    findNodeShapesByTargetObjectsOf(predicate: NamedNode): Term[] {
        return this.getSubjects(`${PREFIX_SHACL}targetObjectsOf`, predicate, null)
            .filter(subject => this.canResolveNodeShape(subject))
    }

    findNodeShapesByLogicalBranch(branch: Term): Term[] {
        const nodeShapes: Term[] = []
        if (this.canResolveNodeShape(branch)) {
            nodeShapes.push(branch)
        }
        for (const nodeTarget of this.getObjects(branch, SHACL_PREDICATE_NODE, null)) {
            if (this.canResolveNodeShape(nodeTarget)) {
                nodeShapes.push(nodeTarget)
            }
        }
        return this.uniqueTerms(nodeShapes)
    }

    isSubclassOf(candidateClass: NamedNode, baseClass: NamedNode, visited = new Set<string>()): boolean {
        if (candidateClass.equals(baseClass)) {
            return true
        }

        const key = termKey(candidateClass)
        if (visited.has(key)) {
            return false
        }
        visited.add(key)

        for (const parent of this.getObjects(candidateClass, RDFS_VOCAB.subClassOf, null)) {
            if (parent.termType === 'NamedNode' && this.isSubclassOf(parent, baseClass, visited)) {
                return true
            }
        }
        return false
    }

    // ---- 2. RDF lists ----

    /** Every well-formed RDF list of the graph, by the identifier of its head. */
    get lists(): Record<string, Term[]> {
        if (!this.listsIndex) {
            this.listsIndex = extractLists(this, { ignoreErrors: true })
        }
        return this.listsIndex
    }

    getList(listNode: Term): Term[] {
        return this.lists[listNode.value] || []
    }

    // ---- 3. Interpretation of shapes ----

    getNodeShape(id: Term): ShaclNodeShape | undefined {
        if (!this.canResolveNodeShape(id)) {
            return undefined
        }

        const key = termKey(id)
        const cached = this.nodeShapes.get(key)
        if (cached) {
            return cached
        }

        const parsed = this.parser.parseNodeShape(id)
        this.nodeShapes.set(key, parsed)
        return parsed
    }

    parseNodeShape(id: Term): ShaclNodeShape {
        return this.parser.parseNodeShape(id)
    }

    getPropertyShape(id: Term): ShaclPropertyShape | undefined {
        const key = termKey(id)
        const cached = this.propertyShapes.get(key)
        if (cached) {
            return cached
        }

        try {
            const parsed = this.parser.parsePropertyShapeIfPresent(id)
            if (parsed) {
                this.propertyShapes.set(key, parsed)
            }
            return parsed
        } catch (error) {
            console.warn(error)
            return undefined
        }
    }

    parsePropertyShape(id: Term): ShaclPropertyShape {
        return this.parser.parsePropertyShape(id)
    }

    // ---- Helpers ----

    private findObjectValueByPredicate(quads: Quad[], predicate: string, prefix: string, languages: string[]): string {
        const object = this.findObjectByPredicate(quads, prefix + predicate, languages)
        return object?.value || ''
    }

    private findObjectByPredicate(quads: Quad[], predicate: string, languages: string[]): Term | undefined {
        let candidate: Term | undefined
        for (const language of languages) {
            for (const quad of quads) {
                if (quad.predicate.value === predicate) {
                    if (quad.object.termType === 'Literal' && quad.object.language === language) {
                        return quad.object
                    }
                    if (quad.object.termType === 'Literal' && !quad.object.language && !candidate) {
                        candidate = quad.object
                    } else if (!candidate) {
                        candidate = quad.object
                    }
                }
            }
        }
        return candidate
    }

    private uniqueTerms<T extends Term>(terms: T[]): T[] {
        return [...new Map(terms.map(term => [termKey(term), term])).values()]
    }

    private canResolveNodeShape(term: Term): term is NodeShapeTerm {
        return this.isNodeShapeTerm(term) &&
            !this.isPropertyShape(term) &&
            (
                this.countQuads(term, RDF_PREDICATE_TYPE, SHACL_OBJECT_NODE_SHAPE, null) > 0 ||
                this.countQuads(term, null, null, null) > 0
            )
    }

    private isNodeShapeTerm(term: Term): term is NodeShapeTerm {
        return term.termType === 'NamedNode' || term.termType === 'BlankNode'
    }

    private isPropertyShape(term: Term): boolean {
        return this.countQuads(term, `${PREFIX_SHACL}path`, null, null) > 0
    }
}

/*
 This code is taken from https://github.com/rdfjs/N3.js/blob/main/src/N3Store.js and adapted to allow rdf:type triples in lists.
 Can be removed as soon as https://github.com/rdfjs/N3.js/issues/546 is fixed.
 (N3's own `Store.extractLists` is therefore not used; whether 2.13 fixed it is an open item in TODO.md.)
*/
export function extractLists(store: Store, { remove = false, ignoreErrors = false } = {}) {
    const lists: Record<string, Term[]> = {}
    const onError = ignoreErrors ? (() => true) :
                  ((node: Term, message: string) => { throw new Error(`${node.value} ${message}`) })

    const tails = store.getQuads(null, PREFIX_RDF + 'rest', PREFIX_RDF + 'nil', null)
    const toRemove = remove ? [...tails] : []
    tails.forEach(tailQuad => {
      const items = []
      let malformed = false
      let head
      let headPos: string
      const graph = tailQuad.graph

      let current: Term | null = tailQuad.subject
      while (current && !malformed) {
        const objectQuads = store.getQuads(null, null, current, null)
        const subjectQuads = store.getQuads(current, null, null, null).filter(quad => !quad.predicate.equals(RDF_PREDICATE_TYPE))
        let quad, first = null, rest = null, parent = null

        for (let i = 0; i < subjectQuads.length && !malformed; i++) {
          quad = subjectQuads[i]
          if (!quad.graph.equals(graph))
            malformed = onError(current, 'not confined to single graph')
          else if (head)
            malformed = onError(current, 'has non-list arcs out')
          else if (quad.predicate.value === PREFIX_RDF + 'first') {
            if (first)
              malformed = onError(current, 'has multiple rdf:first arcs')
            else
              toRemove.push(first = quad)
          }
          else if (quad.predicate.value === PREFIX_RDF + 'rest') {
            if (rest)
              malformed = onError(current, 'has multiple rdf:rest arcs')
            else
              toRemove.push(rest = quad)
          }
          else if (objectQuads.length)
            malformed = onError(current, 'can\'t be subject and object')
          else {
            head = quad
            headPos = 'subject'
          }
        }

        for (let i = 0; i < objectQuads.length && !malformed; ++i) {
          quad = objectQuads[i]
          if (head)
            malformed = onError(current, 'can\'t have coreferences')
          else if (quad.predicate.value === PREFIX_RDF + 'rest') {
            if (parent)
              malformed = onError(current, 'has incoming rdf:rest arcs')
            else
              parent = quad
          }
          else {
            head = quad
            headPos = 'object'
          }
        }

        if (!first)
          malformed = onError(current, 'has no list head')
        else
          items.unshift(first.object)
        current = parent && parent.subject
      }

      if (malformed)
        remove = false
      else if (head) {
        // @ts-ignore
        lists[head[headPos].value] = items
      }
    })

    if (remove)
      store.removeQuads(toRemove)
    return lists
}
