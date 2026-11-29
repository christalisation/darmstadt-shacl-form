import { ShaclNode } from './node'
import { Config } from '../config'
import { BlankNode, DataFactory, NamedNode } from 'n3'
import { PREFIX_SHACL, RDF_PREDICATE_TYPE } from '../shacl/namespace'
import type { NodeShapeTerm } from '../shacl'
import type { ResourceId, ResourceRecord } from '../rdf'

/**
 * Registry of the nodes of the drafts being edited in the DOM-backed form layer.
 *
 * Resources that were saved live in the RDFAuthoring engine (config.authoring);
 * this registry only knows the nodes of the unsaved drafts, for identity
 * allocation, references inside a draft and the hand-over to the engine.
 **/
export class NodeRegistry {
    /** One draft per root shape. */
    public rootNodes: ShaclNode[] = []
    /** Resource opened for editing: its draft stands in for its stored version. */
    public editing: ResourceId | undefined
    /** A single resource is given (data-values-subject) and edited in place: there is no instance list. */
    public directEdit = false
    private allNodesById: Map<string, ShaclNode> = new Map() // the key string will be node.nodeId.id
    public readonly config: Config

    constructor(config: Config) {
        this.config = config
    }

    public build() {
        // remove all previously registered nodes and root nodes
        this.rootNodes = [];
        this.editing = undefined;
        this.directEdit = false;
        this.allNodesById.clear();

        let valuesSubject = this.config.attributes.valuesSubject
        if (valuesSubject?.startsWith('_:')) {
            // The parser relabels blank nodes, so a label cannot be matched; they are reached through the instance list.
            console.warn(`data-values-subject '${valuesSubject}' is a blank node label and cannot be resolved; use the instance list instead`)
            valuesSubject = null
        }
        let rootSubjects = this.config.formGenerator.findRootNodeShapes({
            shapeSubject: this.config.attributes.shapeSubject,
            valuesSubject,
        });
        const valueSubject = valuesSubject ? DataFactory.namedNode(valuesSubject) : undefined;
        if (valueSubject) {
            rootSubjects = this.shapesCompatibleWith(valueSubject, rootSubjects)
        }

        if (valueSubject && rootSubjects.length === 1) {
            // one resource, edited in place
            this.directEdit = true
            this.editing = valueSubject
            this.rootNodes.push(this.createRootNode(rootSubjects[0], valueSubject))
            this.bindDraft(this.rootNodes[0])
            return
        }

        for (const subject of rootSubjects) {
            this.rootNodes.push(this.createRootNode(subject));
        }
        if (valueSubject) {
            this.config.authoring.bind(valueSubject, rootSubjects[0], { root: true })
        }
        this.bindLoadedRoots(rootSubjects)
    }

    /** The instance list replaces the single draft when there are several shapes to create or instances to manage. */
    public get listMode(): boolean {
        return !this.directEdit && (this.rootNodes.length > 1 || this.config.authoring.list({ root: true }).length > 0)
    }

    /** Among the shapes offered for a resource, those whose target class its types match (or that name no class). */
    private shapesCompatibleWith(resource: NamedNode, shapes: NodeShapeTerm[]): NodeShapeTerm[] {
        const types = this.config.authoring.store.getObjects(resource, RDF_PREDICATE_TYPE, null)
        const compatible = shapes.filter(shape => {
            const classes = this.config.formGenerator.getNodeShape(shape)?.targetClasses || []
            return classes.length === 0 || classes.some(clazz => types.some(type => type.equals(clazz)))
        })
        return compatible.length ? compatible : shapes
    }

    /**
     * Claims loaded resources for the root shapes: a resource typed with a shape's
     * target class becomes an instance of it. A blank node that exactly one other
     * resource points at is part of that resource, not an instance of its own.
     */
    private bindLoadedRoots(rootSubjects: NodeShapeTerm[]): void {
        const engine = this.config.authoring
        for (const shape of rootSubjects) {
            for (const node of this.config.formGenerator.getNodeShape(shape)?.targetNodes || []) {
                // a node the shape names is the instance of that shape, when the data describes it
                if (node.termType === 'NamedNode' && !engine.get(node as ResourceId)?.shape && engine.store.countQuads(node, null, null, null) > 0) {
                    engine.bind(node as ResourceId, shape, { root: true })
                }
            }
            for (const clazz of this.config.formGenerator.getNodeShape(shape)?.targetClasses || []) {
                for (const subject of engine.store.getSubjects(RDF_PREDICATE_TYPE, clazz, null)) {
                    if ((subject.termType !== 'NamedNode' && subject.termType !== 'BlankNode') || engine.get(subject as ResourceId)?.shape) {
                        continue
                    }
                    if (subject.termType === 'BlankNode' && engine.store.getQuads(null, null, subject, null).length === 1) {
                        continue
                    }
                    engine.bind(subject as ResourceId, shape, { root: true })
                }
            }
        }
    }

    /** Opens a saved instance for editing: a draft built from the engine's data. */
    public openForEdit(resource: ResourceRecord): ShaclNode {
        this.editing = resource.id
        const shape = resource.shape as NodeShapeTerm
        const node = new ShaclNode(shape, this, resource.id, undefined, undefined, this.config.store.getLabel(shape, this.config.languages) || shape.value)
        this.bindDraft(node)
        return node
    }

    /** Opens a draft for a node a shape names with sh:targetNode: its IRI is fixed and cannot be edited. */
    public openForTarget(shape: NodeShapeTerm, iri: NamedNode): ShaclNode {
        return new ShaclNode(shape, this, iri, undefined, undefined, this.config.store.getLabel(shape, this.config.languages) || shape.value, false, true)
    }

    /** True for a draft that edits a saved instance (as opposed to the draft slot of a shape). */
    public isEditDraft(node: ShaclNode): boolean {
        return !this.rootNodes.includes(node)
    }

    /** Throws an edit draft away; the saved version is unchanged. */
    public closeEdit(node: ShaclNode): void {
        this.discardDraft(node)
        this.editing = undefined
    }

    public createRootNode(subject: NodeShapeTerm, valueSubject?: NamedNode | BlankNode): ShaclNode {
        const label = this.config.store.getLabel(subject, this.config.languages);
        return new ShaclNode(subject, this, valueSubject, undefined, undefined, label || subject.value);
    }

    /** Records an opened resource and its nested nodes in the engine, so that the draft can stand in for them. */
    private bindDraft(root: ShaclNode): void {
        const engine = this.config.authoring
        engine.bind(root.nodeId, root.shaclSubject, { root: true })
        for (const node of root.querySelectorAll<ShaclNode>('shacl-node')) {
            if (!node.linked) {
                engine.bind(node.nodeId, node.shaclSubject, { root: false, owner: node.parent?.nodeId })
            }
        }
    }

    /** Writes a draft root, with the nested resources it owns, into the engine. */
    public saveRoot(node: ShaclNode): void {
        const engine = this.config.authoring
        if (this.editing && !this.editing.equals(node.nodeId)) {
            engine.rename(this.editing, node.nodeId)
        }
        engine.save(node.nodeId, node.toDrafts())
    }

    /** Throws the nodes of a draft away and builds a fresh draft of the same shape. */
    public replaceRootNode(node: ShaclNode): ShaclNode {
        this.discardDraft(node)
        const replacement = this.createRootNode(node.shaclSubject);
        const index = this.rootNodes.indexOf(node);
        if (index >= 0) {
            this.rootNodes[index] = replacement;
        }
        return replacement;
    }

    public discardDraft(root: ShaclNode): void {
        for (const node of [root, ...root.querySelectorAll<ShaclNode>('shacl-node')]) {
            this.unregisterNode(node)
        }
    }

    /** Drafts that hold something to export: the active one if it has a value (or when asked to include it empty). */
    public getSerializableRootNodes(activeRootNode?: ShaclNode, includeEmptyActiveRootNode = false): ShaclNode[] {
        // The resource being edited always stands in for its stored version, even when the user emptied it.
        const isEdited = Boolean(activeRootNode && this.editing?.equals(activeRootNode.nodeId))
        return activeRootNode && (includeEmptyActiveRootNode || isEdited || activeRootNode.hasSerializableValue()) ? [activeRootNode] : [];
    }

    /**
     * Register a new ShaclNode.
     * @param node The ShaclNode to register.
     */
    public registerNode(node: ShaclNode) {
        if (!node.linked || !this.allNodesById.has(node.nodeId.id)) {
            this.allNodesById.set(node.nodeId.id, node)
        }
    }

    /** Forgets a node of a draft, e.g. when the user removes it or the draft is thrown away. */
    public unregisterNode(node: ShaclNode) {
        if (this.allNodesById.get(node.nodeId.id) === node) {
            this.allNodesById.delete(node.nodeId.id)
        }
        this.config.renderedNodes.delete(this.renderedNodeKey(node.shaclSubject, node.nodeId))
    }

    public createNodeId(shapeSubject: NodeShapeTerm, nodeKind?: NamedNode): NamedNode | BlankNode {
        const namespace = this.config.defaultNamespace
        const iri = nodeKind?.value === `${PREFIX_SHACL}IRI` ||
            (nodeKind?.value === `${PREFIX_SHACL}BlankNodeOrIRI` && Boolean(namespace)) ||
            (nodeKind === undefined && Boolean(namespace))
        return this.allocateNodeId(shapeSubject, iri)
    }

    /** A fresh identifier of the requested kind, under the default namespace for an IRI. */
    public allocateNodeId(shapeSubject: NodeShapeTerm, iri: boolean): NamedNode | BlankNode {
        const label = this.config.formGenerator.getNodeShape(shapeSubject)?.label || shapeSubject.value
        return this.config.authoring.allocateId(label, {
            iri,
            namespace: this.config.defaultNamespace || undefined,
            // ids of the draft, and anything shapes or reference data already describe
            isTaken: id => this.allNodesById.has(id.id) || this.config.lookup.countQuads(id, null, null, null) > 0,
        })
    }

    public canUseNodeId(node: ShaclNode, nodeId: NamedNode | BlankNode): boolean {
        if (node.nodeId.equals(nodeId)) {
            return true
        }
        const existingNode = this.allNodesById.get(nodeId.id)
        return (!existingNode || existingNode === node) && !this.config.lookup.countQuads(nodeId, null, null, null)
    }

    public updateNodeId(node: ShaclNode, nodeId: NamedNode | BlankNode): boolean {
        if (!this.canUseNodeId(node, nodeId)) {
            return false
        }

        this.allNodesById.delete(node.nodeId.id)
        this.config.renderedNodes.delete(this.renderedNodeKey(node.shaclSubject, node.nodeId))
        node.nodeId = nodeId
        node.dataset.nodeId = nodeId.id
        this.allNodesById.set(nodeId.id, node)
        this.config.renderedNodes.add(this.renderedNodeKey(node.shaclSubject, nodeId))
        return true
    }

    /** A node of a draft, by identifier. Saved resources are in config.authoring. */
    public findNodeById(nodeId: NamedNode | BlankNode | string): ShaclNode | undefined {
        const id = typeof nodeId === 'string' ? nodeId : nodeId.id
        return this.allNodesById.get(id)
    }

    /** Saved resources whose graph type is the given class. */
    public findNodesByClass(clazz: NamedNode): ResourceRecord[] {
        return this.config.authoring.list({ class: clazz })
    }

    /** Saved resources authored with the given shape. */
    public findNodesByShape(shape: NodeShapeTerm): ResourceRecord[] {
        return this.config.authoring.list({ shape })
    }

    private renderedNodeKey(shapeSubject: NodeShapeTerm, nodeId: NamedNode | BlankNode): string {
        return JSON.stringify([shapeSubject.id, nodeId.id])
    }

}

export { NodeRegistry as ShaclNodeCollection }
