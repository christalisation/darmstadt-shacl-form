import { BlankNode, DataFactory, NamedNode, Store } from 'n3'
import type { ResourceDraft } from '../rdf'
import type { Quad } from 'n3'
import { Term } from '@rdfjs/types'
import { PREFIX_SHACL, RDF_PREDICATE_TYPE } from '../shacl/namespace'
import { ShaclProperty } from './property'
import { createShaclGroup } from './group'
import { createShaclOrCheckboxConstraint, createShaclOrConstraint } from './constraints'
import { Config } from '../config'
import { localName, prefixedName } from '../util'
import { pathToString } from '../shacl'
import { termKey } from '../rdf'
import { NodeRegistry } from './node-registry'
import { FormNodeShape, FormPropertyShape } from '../form-model/model'

/**
 * DOM custom element for a rendered NodeShape instance.
 *
 * Form structure is read from FormNodeShape where available; user-entered RDF
 * data is still owned by DOM/editor state until the future Form Data Model.
 */
export class ShaclNode extends HTMLElement {
    parent: ShaclNode | undefined
    parentPropertyLabel?: string; // label of the parent property,
    shaclSubject: NamedNode | BlankNode
    nodeId: NamedNode | BlankNode
    targetClass: NamedNode | undefined
    targetClasses: NamedNode[] = []
    owlImports: NamedNode[] = []
    /** Loaded triples of this node that the form did not reproduce when it was built. */
    private unrepresented: Quad[] = []
    config: Config
    linked: boolean
    /** The IRI is fixed (a node named by sh:targetNode): no editing, no blank-node toggle. */
    locked: boolean
    private allowedNodeKind: NamedNode | undefined
    nodeRegistry: NodeRegistry
    /** Historical alias for code that still reaches into rendered nodes. */
    nodeCollection: NodeRegistry

    constructor(shaclSubject: NamedNode | BlankNode, nodeRegistry: NodeRegistry, valueSubject: NamedNode | BlankNode | undefined, parent?: ShaclNode, nodeKind?: NamedNode, label?: string, linked?: boolean, locked?: boolean) {
        super()

        this.parent = parent
        this.parentPropertyLabel = label
        this.nodeRegistry = nodeRegistry
        this.nodeCollection = this.nodeRegistry
        this.config = this.nodeRegistry.config
        this.shaclSubject = shaclSubject
        this.linked = linked || false
        this.locked = locked || false
        const formShape = this.config.formGenerator.getNodeShape(shaclSubject)
        this.allowedNodeKind = nodeKind ?? (formShape?.valueConstraints.nodeKind as NamedNode | undefined)
        let nodeId: NamedNode | BlankNode | undefined = valueSubject
        if (!nodeId) {
            // if no value subject given, create a stable readable id based on
            // the shape. User-provided valuesSubject still wins before this.
            if (!nodeKind) {
                nodeKind = formShape?.valueConstraints.nodeKind as NamedNode | undefined
            }
            nodeId = this.nodeRegistry.createNodeId(shaclSubject, nodeKind)
        }
        this.nodeId = nodeId

        // check if the form already contains the node/value pair to prevent recursion
        const renderedNodeKey = JSON.stringify([shaclSubject.id, this.nodeId.id])
        if (this.config.renderedNodes.has(renderedNodeKey)) {
            // node/value pair is already rendered in the form, so just display a reference
            label = label || "Link"
            const labelElem = document.createElement('label')
            labelElem.innerText = label
            labelElem.classList.add('linked')
            this.appendChild(labelElem)

            const anchor = document.createElement('a')
            let refId = this.nodeId.id
            anchor.innerText = refId
            anchor.classList.add('ref-link')
            anchor.onclick = () => {
                // if anchor is clicked, scroll referenced shacl node into view
                this.config.form.querySelector(`shacl-node[data-node-id='${refId}']`)?.scrollIntoView()
            }
            this.appendChild(anchor)
            this.style.flexDirection = 'row'
        } else {
            this.config.renderedNodes.add(renderedNodeKey)
            this.dataset.nodeId = this.nodeId.id
            if (this.config.attributes.showNodeIds !== null) {
                this.appendChild(this.createNodeIdDisplay())
            }
            if (this.config.attributes.showShapeSources !== null) {
                this.appendChild(this.createShapeSourceCaption(this.describeNodeShape(formShape)))
            }

            // first initialize owl:imports, this is needed before adding properties to properly resolve class instances etc.
            this.owlImports.push(...(formShape?.owlImports || []) as NamedNode[])
            this.targetClasses = formShape?.targetClasses as NamedNode[] || []
            this.targetClass = this.targetClasses[0]
            if (formShape) {
                this.appendChild(this.createTypeCaption())
            }

            if (formShape) {
                for (const propertyShape of formShape.properties) {
                    this.addPropertyInstance(propertyShape, valueSubject)
                }
                for (const alternative of formShape.logicalAlternatives) {
                    this.tryResolveOptions(alternative.shapes, valueSubject, alternative.kind)
                }
            } else {
                console.warn(`shape ${shaclSubject.value} could not be compiled into a form; nothing is rendered for it`)
            }

            // a top-level title only for root nodes
            if (label && !parent) {
                const header = document.createElement('h1')
                header.innerText = label
                this.prepend(header)
            }
        }
        this.nodeRegistry.registerNode(this)
        if (valueSubject && !this.linked && this.config.editMode && this.dataset.nodeId) {
            this.captureUnrepresentedValues()
        }
    }

    toRDF(graph: Store, subject?: NamedNode | BlankNode, serializedNodes = new Set<string>()): (NamedNode | BlankNode) {
        if (!subject) {
            subject = this.nodeId
        }
        const serializationKey = JSON.stringify([this.shaclSubject.id, subject.id])
        if (serializedNodes.has(serializationKey)) {
            return subject
        }
        if (this.linked) {
            const originalNode = this.nodeRegistry.findNodeById(subject)
            if (originalNode && originalNode !== this) {
                originalNode.toRDF(graph, subject, serializedNodes)
            }
            return subject
        }

        serializedNodes.add(serializationKey)
        // Output triples for the concrete node once; linked references delegate to the original node above.
        for (const shape of this.querySelectorAll(':scope > shacl-node, :scope > .shacl-group > shacl-node, :scope > shacl-property, :scope > .shacl-group > shacl-property, :scope > .shacl-or-constraint > .shacl-or-content > shacl-property')) {
            (shape as ShaclNode | ShaclProperty).toRDF(graph, subject, serializedNodes)
        }
        const targetClasses = this.getRdfTypeClasses()
        for (const targetClass of targetClasses) {
            graph.addQuad(subject, RDF_PREDICATE_TYPE, targetClass, this.config.valuesGraphId)
        }
        // if this is the root shacl node, check if we should add one of the rdf:type or dcterms:conformsTo predicates
        if (this.config.attributes.generateNodeShapeReference && !this.parent) {
            graph.addQuad(subject, DataFactory.namedNode(this.config.attributes.generateNodeShapeReference), this.shaclSubject, this.config.valuesGraphId)
        }
        return subject
    }

    /**
     * Describes this node, and the nested nodes it owns, as resources for the
     * RDFAuthoring engine: identifier, shape, owner, the predicates the form
     * manages for the node, and its authored triples.
     */
    toDrafts(): ResourceDraft[] {
        const scratch = new Store()
        this.toRDF(scratch)
        const nodes = [this, ...this.querySelectorAll<ShaclNode>('shacl-node')]
            .filter(node => node === this || (!node.linked && node.hasSerializableValue()))
        const drafts = new Map<string, ResourceDraft>()
        for (const node of nodes) {
            const existing = drafts.get(node.nodeId.id)
            if (existing) {
                // several sub-forms (one per value shape) describe one value node
                existing.managedPredicates.push(...node.managedPredicates())
                existing.quads.push(...node.retainedQuads())
                continue
            }
            drafts.set(node.nodeId.id, {
                id: node.nodeId,
                shape: node.shaclSubject,
                owner: node === this ? undefined : node.parent?.nodeId,
                managedPredicates: node.managedPredicates(),
                quads: [...scratch.getQuads(node.nodeId, null, null, null), ...node.retainedQuads()],
            })
        }
        return [...drafts.values()]
    }

    /** Predicates this node's form writes: those of its shape (also inside logical branches), rdf:type, and the shape reference of a root. */
    private managedPredicates(): Term[] {
        const predicates = new Map<string, Term>([[RDF_PREDICATE_TYPE.value, RDF_PREDICATE_TYPE]])
        const addPaths = (property: FormPropertyShape) => {
            for (const path of [property.writablePath, ...(property.pathAlternatives || [])]) {
                if (path) {
                    predicates.set(path.value, path)
                }
            }
        }
        const addShape = (shape: Term) => {
            for (const property of this.config.formGenerator.getNodeShape(shape)?.properties || []) {
                addPaths(property)
            }
            const asProperty = this.config.formGenerator.getPropertyShape(shape)
            if (asProperty?.path) {
                addPaths(asProperty)
            }
        }
        addShape(this.shaclSubject)
        for (const alternative of this.config.formGenerator.getNodeShape(this.shaclSubject)?.logicalAlternatives || []) {
            alternative.shapes.forEach(addShape)
        }
        if (this.config.attributes.generateNodeShapeReference && !this.parent) {
            const reference = DataFactory.namedNode(this.config.attributes.generateNodeShapeReference)
            predicates.set(reference.value, reference)
        }
        return [...predicates.values()]
    }

    /**
     * Right after the form was built from existing data, serialises the node and
     * remembers the loaded triples it did not reproduce: values no property could
     * show (a literal where the shape wants a node, an unresolved logical branch,
     * an alternative path without a branch shape). The form cannot edit them, but
     * saving the node must not treat them as removed.
     */
    private captureUnrepresentedValues(): void {
        const managed = new Set(this.managedPredicates().map(termKey))
        const reproduced = new Store()
        this.toRDF(reproduced, undefined, new Set())
        const reproducedKeys = new Set(reproduced.getQuads(this.nodeId, null, null, null).map(quad => `${quad.predicate.value} ${termKey(quad.object)}`))
        this.unrepresented = this.config.authoring.store.getQuads(this.nodeId, null, null, null)
            .filter(quad => managed.has(termKey(quad.predicate)) && !quad.predicate.equals(RDF_PREDICATE_TYPE))
            .filter(quad => !reproducedKeys.has(`${quad.predicate.value} ${termKey(quad.object)}`))
        if (this.unrepresented.length) {
            console.warn(`kept ${this.unrepresented.length} loaded value(s) of ${this.nodeId.value} that the form cannot show:`, this.unrepresented.map(quad => `${quad.predicate.value} ${quad.object.value}`))
        }
    }

    private retainedQuads(): Quad[] {
        return this.unrepresented
    }

    hasSerializableValue(): boolean {
        if (this.linked) {
            return true
        }
        for (const shape of this.querySelectorAll(':scope > shacl-node, :scope > .shacl-group > shacl-node, :scope > shacl-property, :scope > .shacl-group > shacl-property, :scope > .shacl-or-constraint > .shacl-or-content > shacl-property')) {
            if ((shape as ShaclNode | ShaclProperty).hasSerializableValue()) {
                return true
            }
        }
        return false
    }

    addPropertyInstance(formPropertyShape: FormPropertyShape, valueSubject: NamedNode | BlankNode | undefined) {
        let parentElement: HTMLElement = this
        // check if property belongs to a group
        const groupSubject = formPropertyShape.group?.value
        if (groupSubject) {
            if (this.config.groups.indexOf(groupSubject) > -1) {
                // check if group element already exists, otherwise create it
                let group = this.querySelector(`:scope > .shacl-group[data-subject='${groupSubject}']`) as HTMLElement
                if (!group) {
                    group = createShaclGroup(groupSubject, this.config)
                    this.appendChild(group)
                }
                parentElement = group
            } else {
                console.warn('ignoring unknown group reference', groupSubject, 'existing groups:', this.config.groups)
            }
        }
        const property = new ShaclProperty(formPropertyShape, this, this.config, valueSubject)
        // do not add empty properties (i.e. properties with no instances). This can be the case e.g. in viewer mode when there is no data for the respective property.
        if (property.childElementCount > 0) {
            parentElement.appendChild(property)
            if (this.config.attributes.showShapeSources !== null) {
                property.prepend(this.createShapeSourceCaption(this.describePropertyShape(formPropertyShape)))
            }
        }
    }

    /**
     * sh:xone: a single choice (a select), or the one branch the existing data belongs to.
     * sh:or: one checkbox per branch; the branches the existing data has values for are
     * enabled. A branch with nothing to author keeps the older behaviour (no selector,
     * the first branch with data is shown).
     */
    tryResolveOptions(options: Term[], valueSubject: NamedNode | BlankNode | undefined, kind: 'or' | 'xone' = 'xone') {
        if (kind === 'or' && this.hasRenderableConstraintOptions(options)) {
            const checked = valueSubject ? this.config.formGenerator.matchNodeLogicalBranches(options, valueSubject, this.config.lookup) : []
            const checkboxes = createShaclOrCheckboxConstraint(options, this, this.config, valueSubject, checked)
            if (checkboxes) {
                this.appendChild(checkboxes)
                return
            }
        }
        if (valueSubject) {
            // Existing RDF data can determine an already-authored logical branch.
            const resolvedProperties = this.config.formGenerator.matchNodeLogicalOption(options, valueSubject, this.config.lookup)
            if (resolvedProperties.length) {
                for (const property of resolvedProperties) {
                    this.addPropertyInstance(property, valueSubject)
                }
                return
            }
        }
        if (this.hasRenderableConstraintOptions(options)) {
            this.appendChild(createShaclOrConstraint(options, this, this.config))
        }
    }

    /** A selector is shown only when every branch has fields to author: a node shape with renderable properties, or a property shape. */
    private hasRenderableConstraintOptions(options: Term[]): boolean {
        return options.length > 0 && options.every(option =>
            Boolean(this.config.formGenerator.getNodeShape(option)?.properties.length) ||
            Boolean(this.config.formGenerator.getPropertyShape(option)))
    }

    /** Short readable name of a shape: the last segment of its IRI, or _:id for a blank node. */
    private shapeName(shape: Term): string {
        return shape.termType === 'BlankNode' ? `_:${shape.value}` : localName(shape.value)
    }

    private describeNodeShape(formShape: FormNodeShape | undefined): string {
        const composed = (formShape?.composedNodeShapes || []).map(shape => this.shapeName(shape))
        return `shape: ${this.shapeName(this.shaclSubject)}` + (composed.length ? ` + ${composed.join(', ')}` : '')
    }

    /** The chain of shapes through which a field became part of this node, then the property shape itself. */
    private describePropertyShape(property: FormPropertyShape): string {
        const chain = property.sourceShapes.map(shape => this.shapeName(shape)).join(' › ')
        const paths = property.writablePath
            ? localName(property.writablePath.value)
            : (property.pathAlternatives || []).map(path => localName(path.value)).join(' | ') || (property.path ? pathToString(property.path) : 'none')
        // an anonymous property shape has no name worth showing: its path identifies it
        const name = property.id.termType === 'BlankNode' ? '' : `${this.shapeName(property.id)}, `
        return `from ${chain} · ${name}path ${paths}`
    }

    /** The rdf:type classes this node will get, so that the author sees what is being created. */
    private createTypeCaption(): HTMLElement {
        const classes = this.getRdfTypeClasses().map(clazz => prefixedName(clazz.value, this.config.prefixes))
        const caption = document.createElement('div')
        caption.classList.add('type-chip')
        caption.innerText = classes.length ? `rdf:type ${classes.join(', ')}` : 'no rdf:type'
        return caption
    }

    private createShapeSourceCaption(text: string): HTMLElement {
        const caption = document.createElement('div')
        caption.classList.add('shape-source')
        caption.innerText = text
        return caption
    }

    /** Which kinds of identifier sh:nodeKind allows. */
    private allowedIdKinds(): 'iri' | 'blank' | 'both' {
        const kind = this.allowedNodeKind?.value
        if (kind === `${PREFIX_SHACL}IRI`) {
            return 'iri'
        }
        return kind === `${PREFIX_SHACL}BlankNode` ? 'blank' : 'both'
    }

    private refreshNodeIdDisplay(): void {
        this.querySelector(':scope > .node-id-display')?.replaceWith(this.createNodeIdDisplay())
    }

    private createNodeIdDisplay(): HTMLElement {
        const wrapper = document.createElement('div')
        wrapper.classList.add('node-id-display')
        const isBlank = this.nodeId.termType === 'BlankNode'

        if (!this.config.editMode || this.linked || this.locked) {
            wrapper.appendChild(this.createNodeIdLabel(isBlank ? 'Blank node:' : 'IRI:'))
            wrapper.appendChild(this.createNodeIdValue(isBlank ? this.nodeId.id : this.nodeId.value))
            if (this.locked) {
                const fixed = document.createElement('span')
                fixed.classList.add('node-id-fixed')
                fixed.innerText = '(fixed by sh:targetNode)'
                wrapper.appendChild(fixed)
            }
            return wrapper
        }

        if (isBlank) {
            wrapper.appendChild(this.createNodeIdLabel('Blank node:'))
            wrapper.appendChild(this.createNodeIdValue(this.nodeId.id))
        } else {
            const label = document.createElement('label')
            label.classList.add('node-id-label')
            label.innerText = 'IRI:'
            const input = document.createElement('input')
            input.classList.add('node-id-editor')
            input.setAttribute('aria-label', 'RDF node IRI')
            input.value = this.nodeId.value
            const select = this.createNamespaceSelect(input)
            input.addEventListener('change', () => {
                const value = input.value.trim()
                const currentValue = this.nodeId.value
                if (!this.isValidIri(value)) {
                    input.setCustomValidity('Enter a valid absolute IRI.')
                    input.reportValidity()
                    input.value = currentValue
                } else if (!this.nodeRegistry.updateNodeId(this, DataFactory.namedNode(value))) {
                    input.setCustomValidity('This IRI is already used in the form or loaded graph.')
                    input.reportValidity()
                    input.value = currentValue
                } else {
                    input.setCustomValidity('')
                    input.value = this.nodeId.value
                }
                select.sync()
            })
            wrapper.appendChild(label)
            wrapper.appendChild(select.element)
            wrapper.appendChild(input)
        }

        if (this.allowedIdKinds() === 'both') {
            wrapper.appendChild(this.createBlankNodeToggle(isBlank))
        }
        return wrapper
    }

    /** Checkbox that switches the node between an IRI and a blank node. */
    private createBlankNodeToggle(isBlank: boolean): HTMLElement {
        const label = document.createElement('label')
        label.classList.add('node-id-blank-toggle')
        const checkbox = document.createElement('input')
        checkbox.type = 'checkbox'
        checkbox.classList.add('node-id-blank')
        checkbox.checked = isBlank
        checkbox.addEventListener('change', () => {
            const toBlank = checkbox.checked
            const nodeId = this.nodeRegistry.allocateNodeId(this.shaclSubject, !toBlank)
            if (this.nodeRegistry.updateNodeId(this, nodeId)) {
                this.refreshNodeIdDisplay()
            } else {
                checkbox.checked = !toBlank
            }
        })
        label.appendChild(checkbox)
        label.appendChild(document.createTextNode(' Blank node'))
        return label
    }

    /** Select that rewrites the namespace part of the IRI in `input`; `sync` follows the IRI after any change. */
    private createNamespaceSelect(input: HTMLInputElement): { element: HTMLSelectElement, sync: () => void } {
        const select = document.createElement('select')
        select.classList.add('node-id-namespace')
        select.setAttribute('aria-label', 'Namespace of the IRI')
        const known = this.config.knownNamespaces()
        if (this.config.defaultNamespace && !known.some(entry => entry.namespace === this.config.defaultNamespace)) {
            known.push({ prefix: 'default', namespace: this.config.defaultNamespace })
        }
        const other = document.createElement('option')
        other.value = ''
        other.innerText = 'other'
        select.appendChild(other)
        for (const entry of known) {
            const option = document.createElement('option')
            option.value = entry.namespace
            option.innerText = `${entry.prefix}:`
            option.title = entry.namespace
            select.appendChild(option)
        }
        // the longest namespace the IRI starts with
        const namespaceOf = (iri: string) => known
            .map(entry => entry.namespace)
            .filter(namespace => iri.startsWith(namespace))
            .sort((a, b) => b.length - a.length)[0] || ''
        let current = namespaceOf(this.nodeId.value)
        select.value = current
        select.addEventListener('change', () => {
            if (!current) {
                select.value = ''
                return
            }
            input.value = select.value + this.nodeId.value.slice(current.length)
            input.dispatchEvent(new Event('change'))
        })
        return {
            element: select,
            sync: () => {
                current = namespaceOf(this.nodeId.value)
                select.value = current
            },
        }
    }

    private createNodeIdLabel(text: string): HTMLElement {
        const label = document.createElement('span')
        label.classList.add('node-id-label')
        label.innerText = text
        return label
    }

    private createNodeIdValue(text: string): HTMLElement {
        const value = document.createElement('span')
        value.classList.add('node-id-value')
        value.innerText = text
        return value
    }

    private getRdfTypeClasses(): NamedNode[] {
        const targetClasses = this.targetClasses.length ? [...this.targetClasses] : (this.targetClass ? [this.targetClass] : [])
        const formShape = this.config.formGenerator.getNodeShape(this.shaclSubject)
        for (const composedShape of formShape?.composedNodeShapes || []) {
            for (const targetClass of this.config.formGenerator.getNodeShape(composedShape)?.targetClasses || []) {
                targetClasses.push(DataFactory.namedNode(targetClass.value))
            }
        }
        return [...new Map(targetClasses.map(targetClass => [targetClass.value, targetClass])).values()]
    }

    private isValidIri(value: string): boolean {
        if (!value || /\s/.test(value)) {
            return false
        }
        try {
            new URL(value)
            return true
        } catch {
            return false
        }
    }

}

window.customElements.define('shacl-node', ShaclNode)
