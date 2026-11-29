import { DataFactory, Store } from 'n3'
import { Literal, NamedNode, Term } from '@rdfjs/types'
import {
    getAlternativePredicatePaths,
    getPredicatePath,
    NodeShapeTerm,
    pathToString,
    ShaclConstraint,
    ShaclNodeShape,
    ShaclPropertyShape,
    SHACLStore,
} from '../shacl'
import { DATA_GRAPH, DCTERMS_PREDICATE_CONFORMS_TO, PREFIX_RDF, RDF_PREDICATE_TYPE, SHACL_OBJECT_IRI, SHACL_PREDICATE_TARGET_CLASS } from '../shacl/namespace'
import { QuadSource, termKey } from '../rdf'
import { FormLogicalAlternative, FormNodeShape, FormPropertyShape, FormValueConstraints } from './model'

export interface FormGeneratorOptions {
    languages: string[]
    prefixes?: Record<string, unknown>
    /** The authored data, read in every graph. Without it, the data is read from the loaded-data graph of the shapes store. */
    dataStore?: () => Store
}

export type RootShapeOptions = {
    shapeSubject?: string | null,
    valuesSubject?: string | null,
}

/**
 * Decides what the form shows, without building any DOM.
 *
 * It reads the SHACL semantic model and answers four questions:
 * 1. what is the form of a node shape or property shape (`getNodeShape`,
 *    `getPropertyShape`: the compiled FormNodeShape / FormPropertyShape, cached);
 * 2. which shapes are the entry points of the form (`findRootNodeShapes`);
 * 3. which branch of an sh:or / sh:xone an existing value belongs to
 *    (`matchLogicalOption`, `matchNodeLogicalOption`);
 * 4. how each SHACL constraint is projected (`applyConstraint`, section by
 *    constraint kind).
 *
 * SHACL targets describe validation scope, not authoring entry points, so the
 * root selection stays conservative. The cache holds every compilable
 * NodeShape: root selection never removes shapes from it, because nested and
 * logical resolution depend on the full set.
 */
export class FormGenerator {
    private readonly cache = new Map<string, FormNodeShape>()
    private readonly propertyCache = new Map<string, FormPropertyShape>()

    constructor(
        private readonly shacl: SHACLStore,
        private readonly options: FormGeneratorOptions,
    ) {}

    // ---- 1. The form of a shape (cached) ----

    getNodeShape(id: Term): FormNodeShape | undefined {
        const key = termKey(id)
        const cached = this.cache.get(key)
        if (cached) {
            return cached
        }

        const semanticShape = this.shacl.getNodeShape(id)
        if (!semanticShape) {
            return undefined
        }

        const formShape = this.compileNodeShape(semanticShape)
        this.cache.set(key, formShape)
        for (const property of formShape.properties) {
            this.propertyCache.set(termKey(property.id), property)
        }
        return formShape
    }

    getPropertyShape(propertyShape: Term): FormPropertyShape | undefined {
        const key = termKey(propertyShape)
        const cached = this.propertyCache.get(key)
        if (cached) {
            return cached
        }

        for (const nodeShape of this.shacl.getNodeShapeSubjects()) {
            const formShape = this.getNodeShape(nodeShape)
            const property = formShape?.properties.find(property => termKey(property.id) === key)
            if (property) {
                this.propertyCache.set(key, property)
                return property
            }
        }

        try {
            const semanticProperty = this.shacl.parsePropertyShape(propertyShape)
            const property = this.compilePropertyShape(semanticProperty)
            this.propertyCache.set(key, property)
            return property
        } catch (error) {
            console.warn(error)
            return undefined
        }
    }

    getCompatibleNodeShapeTerms(baseShape: Term): Term[] {
        // Read the target classes from the semantic registry: compiling the
        // base shape here would re-enter the compiler, which asks for compatible
        // shapes while compiling, and never terminates on recursive shapes.
        const baseClasses = this.shacl.getTargetClasses(baseShape)
        if (baseClasses.length === 0) {
            return []
        }

        const candidates: Term[] = []
        for (const candidateSubject of this.shacl.getNodeShapeSubjects()) {
            if (termKey(candidateSubject) === termKey(baseShape)) {
                continue
            }
            const candidate = this.shacl.getNodeShape(candidateSubject)
            const candidateClasses = candidate?.targets.flatMap(target => target.kind === 'class' ? [target.class] : []) || []
            if (candidateClasses.some(candidateClass =>
                // A compatible shape is a more specific choice (proper subclass).
                // A shape that targets the very same class is another view of the
                // base shape, not an alternative to it.
                baseClasses.some(baseClass => !candidateClass.equals(baseClass) && this.shacl.isSubclassOf(candidateClass, baseClass))
            )) {
                candidates.push(candidateSubject)
            }
        }
        return candidates
    }

    // ---- 2. Entry points of the form ----

    private get data(): Store {
        return this.options.dataStore ? this.options.dataStore() : this.shacl
    }

    private get dataGraph() {
        return this.options.dataStore ? null : DATA_GRAPH
    }

    findRootNodeShapes(options: RootShapeOptions = {}): NodeShapeTerm[] {
        const rootShapes: NodeShapeTerm[] = []

        if (options.shapeSubject) {
            const subjects = options.shapeSubject.split(' ').map(subject => subject.trim()).filter(Boolean)
            for (const subjectIri of subjects) {
                const subject = DataFactory.namedNode(subjectIri)
                if (this.shacl.isNodeShape(subject)) {
                    rootShapes.push(subject)
                } else {
                    console.warn(`shapes graph does not contain requested root shape ${subjectIri}`)
                }
            }
            return this.uniqueNodeShapes(rootShapes)
        }

        if (options.valuesSubject && this.data.countQuads(null, null, null, this.dataGraph) > 0) {
            const valueSubject = DataFactory.namedNode(options.valuesSubject)
            const valueSubjectTypes = [
                ...this.data.getQuads(valueSubject, RDF_PREDICATE_TYPE, null, this.dataGraph),
                ...this.data.getQuads(valueSubject, DCTERMS_PREDICATE_CONFORMS_TO, null, this.dataGraph),
            ]

            if (valueSubjectTypes.length === 0) {
                console.warn(`value subject '${options.valuesSubject}' has neither ${RDF_PREDICATE_TYPE.id} nor ${DCTERMS_PREDICATE_CONFORMS_TO.id} statement`)
            }

            for (const valueSubjectType of valueSubjectTypes) {
                if (this.shacl.isNodeShape(valueSubjectType.object)) {
                    rootShapes.push(valueSubjectType.object)
                }
            }

            for (const valueSubjectType of valueSubjectTypes) {
                const shapesForType = this.shacl.getQuads(null, SHACL_PREDICATE_TARGET_CLASS, valueSubjectType.object, null)
                for (const shape of shapesForType) {
                    if (this.shacl.isNodeShape(shape.subject)) {
                        rootShapes.push(shape.subject)
                    }
                }
            }

            if (rootShapes.length > 0) {
                return this.uniqueNodeShapes(rootShapes)
            }

            console.error(`value subject '${options.valuesSubject}' has no shacl shape definition in the shapes graph`)
            return []
        }

        return this.uniqueNodeShapes(this.shacl.getNodeShapeSubjects())
    }

    private uniqueNodeShapes(nodes: NodeShapeTerm[]): NodeShapeTerm[] {
        return [...new Map(nodes.map(node => [termKey(node), node])).values()]
    }

    // ---- 3. Which branch an existing value belongs to ----

    /**
     * The branch of a property-level sh:or / sh:xone that an existing value
     * belongs to, or undefined. A literal belongs to the branch with its
     * datatype. A typed node belongs to the branch whose sh:node shape targets
     * one of its classes, or whose sh:class is one of them. An untyped node
     * belongs to the branch whose sh:node shape describes data it already has,
     * or else to a branch that asks for an IRI.
     */
    matchLogicalOption(options: Term[], value: Term, data: QuadSource): Term | undefined {
        const types = value.termType === 'Literal' ? [] : data.getObjects(value, RDF_PREDICATE_TYPE, null)
        for (const option of options) {
            const conditions = this.branchConditions(option)
            if (value.termType === 'Literal') {
                if (conditions.datatype?.equals((value as Literal).datatype)) {
                    return option
                }
            } else if (types.length > 0) {
                const byNodeShape = conditions.nodeShapes.some(shape =>
                    this.getNodeShape(shape)?.targetClasses.some(targetClass => types.some(type => targetClass.equals(type))))
                if (byNodeShape || (conditions.class !== undefined && types.some(type => type.equals(conditions.class!)))) {
                    return option
                }
            } else if (conditions.nodeShapes.some(shape => this.hasDataFor(shape, value, data)) || (conditions.nodeKind && conditions.nodeKind.equals(SHACL_OBJECT_IRI))) {
                return option
            }
        }
        return undefined
    }

    /**
     * The properties of the branch of a node-level sh:or / sh:xone that an
     * existing node belongs to: the first branch with a property the node
     * already has data for. Empty when no branch fits.
     */
    matchNodeLogicalOption(options: Term[], value: Term, data: QuadSource): FormPropertyShape[] {
        for (const option of options) {
            const properties = this.getNodeShape(option)?.properties || []
            if (properties.some(property => this.hasDataOn(property, value, data))) {
                return properties
            }
        }
        return []
    }

    /**
     * Every branch of a node-level sh:or that an existing node has data for: the
     * node may belong to several. Same test as matchNodeLogicalOption ("has a value
     * on one of the branch's properties"), so a half-filled branch is included and a
     * branch with nothing to author is not. A branch that is a property shape counts
     * through its own path. This is a heuristic for what to show, not a check of
     * which branches the node satisfies.
     */
    matchNodeLogicalBranches(options: Term[], value: Term, data: QuadSource): Term[] {
        return options.filter(option => {
            const nodeShape = this.getNodeShape(option)
            const properties = nodeShape?.properties.length ? nodeShape.properties : [this.getPropertyShape(option)].filter(property => property?.path) as FormPropertyShape[]
            return properties.some(property => this.hasDataOn(property, value, data))
        })
    }

    /** What a branch asks of its value, read from the compiled node shape or property shape of the branch. */
    private branchConditions(option: Term): { datatype?: NamedNode, class?: NamedNode, nodeKind?: NamedNode, nodeShapes: Term[] } {
        const nodeShape = this.getNodeShape(option)
        if (nodeShape) {
            const { datatype, class: clazz, nodeKind } = nodeShape.valueConstraints
            return { datatype, class: clazz, nodeKind, nodeShapes: nodeShape.referencedNodeShapes }
        }
        const propertyShape = this.getPropertyShape(option)
        if (propertyShape) {
            return { datatype: propertyShape.datatype, class: propertyShape.class, nodeKind: propertyShape.nodeKind, nodeShapes: propertyShape.nodeShapes }
        }
        return { nodeShapes: [] }
    }

    /** True when the value already has data for a property that the node shape describes. */
    private hasDataFor(nodeShape: Term, value: Term, data: QuadSource): boolean {
        return (this.getNodeShape(nodeShape)?.properties || []).some(property => this.hasDataOn(property, value, data))
    }

    private hasDataOn(property: FormPropertyShape, value: Term, data: QuadSource): boolean {
        return [property.writablePath, ...(property.pathAlternatives || [])]
            .some(path => path && data.countQuads(value, path, null, null) > 0)
    }

    // ---- 4. Projection of SHACL constraints into form semantics ----

    compileNodeShape(shape: ShaclNodeShape): FormNodeShape {
        const effectiveShape = this.shacl.resolveEffectiveNodeShape(shape)
        const effectiveProperties = effectiveShape?.properties || shape.propertyShapes.map(property => ({
            property,
            sourceShapes: [shape.id],
        }))
        const semanticSiblings = effectiveProperties.map(entry => entry.property)
        const properties = this.getRenderableProperties(
            effectiveProperties.map(entry => this.compilePropertyShape(entry.property, semanticSiblings, entry.sourceShapes))
        )
        return {
            id: shape.id,
            label: this.resolveLabel(shape) || this.fallbackLabel(shape.id),
            description: this.resolveDescription(shape)?.value,
            messages: shape.metadata.messages,
            seeAlso: shape.metadata.seeAlso,
            isDefinedBy: shape.metadata.isDefinedBy,
            owlImports: shape.metadata.owlImports,
            targetNodes: shape.targets.flatMap(target => target.kind === 'node' ? [target.node] : []),
            targetClasses: shape.targets.flatMap(target => target.kind === 'class' ? [target.class] : []),
            valueConstraints: this.compileValueConstraints(effectiveShape?.constraints || shape.constraints),
            properties,
            referencedNodeShapes: this.uniqueTerms(shape.constraints.flatMap(constraint => constraint.kind === 'node' ? [constraint.shape] : [])),
            composedNodeShapes: effectiveShape?.composedNodeShapes || this.composedNodeShapes(shape.constraints),
            logicalAlternatives: this.logicalAlternatives(effectiveShape?.constraints || shape.constraints),
        }
    }

    compilePropertyShape(shape: ShaclPropertyShape, siblings: ShaclPropertyShape[] = [], sourceShapes: Term[] = []): FormPropertyShape {
        const property: FormPropertyShape = {
            id: shape.id,
            label: this.resolveLabel(shape) || this.fallbackPropertyLabel(shape),
            description: this.resolveDescription(shape),
            messages: shape.metadata.messages,
            seeAlso: shape.metadata.seeAlso,
            isDefinedBy: shape.metadata.isDefinedBy,
            path: shape.path,
            writablePath: shape.path ? getPredicatePath(shape.path) : undefined,
            pathAlternatives: shape.path ? getAlternativePredicatePaths(shape.path) : undefined,
            pathAlternativeLabels: {},
            pathAlternativeBranches: {},
            group: shape.metadata.group,
            order: shape.metadata.order,
            defaultValue: shape.metadata.defaultValue,
            singleLine: shape.metadata.singleLine,
            readonly: shape.metadata.readonly,
            cssClass: shape.metadata.cssClass,
            owlImports: shape.metadata.owlImports,
            nodeShapes: [],
            nestedNodeShapes: [],
            compatibleNodeShapes: [],
            valueNodeShapes: [],
            logicalAlternatives: [],
            sourceShapes: sourceShapes.length ? [...sourceShapes] : [shape.id],
        }

        for (const constraint of shape.constraints) {
            this.applyConstraint(property, constraint)
        }

        if (property.class && !property.nodeShape) {
            property.nodeShape = this.shacl.findNodeShapeByTargetClass(property.class)
            if (property.nodeShape) {
                property.nodeShapes.push(property.nodeShape)
            }
        }

        if (property.nodeShape) {
            property.compatibleNodeShapes = this.getCompatibleNodeShapeTerms(property.nodeShape)
        }
        // A value must conform to every sh:node shape, so each one contributes:
        // structural shapes as nested forms of the same value node, value-only
        // shapes as constraints on the value editor.
        for (const nodeShape of [...property.nodeShapes]) {
            if (this.hasRenderableNodeShapeContent(nodeShape)) {
                property.nestedNodeShapes.push(nodeShape)
            } else {
                this.mergeValueNodeShapeConstraints(property, nodeShape)
            }
        }

        for (const targetShape of this.findValueNodeShapesByTargetObjectsOf(property)) {
            // sh:targetObjectsOf(p) means objects reached through predicate p
            // will be focus nodes for the target shape during validation, so it
            // can inform value-node authoring without becoming a root policy.
            if (this.hasRenderableNodeShapeContent(targetShape)) {
                property.nestedNodeShapes.push(targetShape)
            } else {
                this.mergeValueNodeShapeConstraints(property, targetShape)
            }
        }
        property.nestedNodeShapes = this.uniqueTerms(property.nestedNodeShapes)
        property.valueNodeShapes = this.uniqueTerms([
            ...property.nestedNodeShapes,
            ...property.compatibleNodeShapes,
            ...this.findValueNodeShapesByLogicalAlternatives(property),
        ])

        for (const alternative of property.pathAlternatives || []) {
            property.pathAlternativeLabels[alternative.value] = this.findAlternativePathLabel(alternative, siblings)
            const branch = this.findAlternativePathBranch(alternative, siblings)
            if (branch) {
                // Branch-specific PropertyShapes carry the authoring semantics
                // for a predicate inside sh:alternativePath.
                property.pathAlternativeBranches[alternative.value] = this.compilePropertyShape(branch, [], sourceShapes)
                continue
            }

            const targetDerivedBranch = this.createTargetObjectsOfAlternativeBranch(alternative, shape)
            if (targetDerivedBranch) {
                const compiledBranch = this.compilePropertyShape(targetDerivedBranch, [], sourceShapes)
                if (this.hasAuthoringProjection(compiledBranch)) {
                    // A target-derived branch is only projectable when it
                    // yields concrete form/value semantics; otherwise the path
                    // remains known but unavailable for authoring.
                    property.pathAlternativeBranches[alternative.value] = compiledBranch
                }
            }
        }

        return property
    }

    /**
     * What the form does with each constraint of a property shape:
     * - datatype, nodeKind, class, languageIn, in, hasValue: choose and
     *   configure the value editor (number, date, list, language-tagged text,
     *   fixed value, reference to an existing instance of a class);
     * - minCount, maxCount: decide how many values the author can add (and
     *   whether the field is marked required);
     * - minLength, maxLength, min/maxInclusive, min/maxExclusive, pattern:
     *   attributes of the editor; SHACL validation stays authoritative;
     * - node, and: the value is a nested node, edited by a nested form;
     * - or, xone: the author picks one alternative (a selector), kept per kind;
     * - qualifiedValueShape: a value shape that also gives the counts.
     * Constraints not listed here are left to validation only.
     */
    private applyConstraint(property: FormPropertyShape, constraint: ShaclConstraint): void {
        switch (constraint.kind) {
            case 'datatype':
                property.datatype = constraint.datatype
                break
            case 'nodeKind':
                property.nodeKind = constraint.nodeKind
                break
            case 'class':
                property.class = constraint.class
                break
            case 'node':
                property.nodeShape = property.nodeShape || constraint.shape
                if (!property.nodeShapes.some(shape => termKey(shape) === termKey(constraint.shape))) {
                    property.nodeShapes.push(constraint.shape)
                }
                break
            case 'minCount':
                property.minCount = constraint.value
                break
            case 'maxCount':
                property.maxCount = constraint.value
                break
            case 'minLength':
                property.minLength = constraint.value
                break
            case 'maxLength':
                property.maxLength = constraint.value
                break
            case 'minInclusive':
                property.minInclusive = Number(constraint.value.value)
                break
            case 'maxInclusive':
                property.maxInclusive = Number(constraint.value.value)
                break
            case 'minExclusive':
                property.minExclusive = Number(constraint.value.value)
                break
            case 'maxExclusive':
                property.maxExclusive = Number(constraint.value.value)
                break
            case 'pattern':
                property.pattern = constraint.pattern
                break
            case 'languageIn':
                property.languageIn = constraint.languages.map(language => DataFactory.literal(language))
                property.datatype = DataFactory.namedNode(PREFIX_RDF + 'langString')
                break
            case 'in':
                property.shaclIn = constraint.values
                break
            case 'hasValue':
                property.hasValue = constraint.value
                break
            case 'or':
            case 'xone':
                property.logicalAlternatives.push({ kind: constraint.kind, shapes: constraint.shapes })
                break
            case 'and':
                property.nestedNodeShapes.push(...constraint.shapes)
                break
            case 'qualifiedValueShape':
                property.qualifiedValueShape = constraint.shape
                if (constraint.minCount !== undefined) property.minCount = constraint.minCount
                if (constraint.maxCount !== undefined) property.maxCount = constraint.maxCount
                break
        }
    }

    private applyValueConstraint(value: FormValueConstraints, constraint: ShaclConstraint): void {
        switch (constraint.kind) {
            case 'datatype':
                value.datatype = constraint.datatype
                break
            case 'nodeKind':
                value.nodeKind = constraint.nodeKind
                break
            case 'class':
                value.class = constraint.class
                break
            case 'minLength':
                value.minLength = constraint.value
                break
            case 'maxLength':
                value.maxLength = constraint.value
                break
            case 'minInclusive':
                value.minInclusive = Number(constraint.value.value)
                break
            case 'maxInclusive':
                value.maxInclusive = Number(constraint.value.value)
                break
            case 'minExclusive':
                value.minExclusive = Number(constraint.value.value)
                break
            case 'maxExclusive':
                value.maxExclusive = Number(constraint.value.value)
                break
            case 'pattern':
                value.pattern = constraint.pattern
                break
            case 'languageIn':
                value.languageIn = constraint.languages.map(language => DataFactory.literal(language))
                value.datatype = DataFactory.namedNode(PREFIX_RDF + 'langString')
                break
            case 'in':
                value.shaclIn = constraint.values
                break
            case 'hasValue':
                value.hasValue = constraint.value
                break
        }
    }

    private compileValueConstraints(constraints: ShaclConstraint[]): FormValueConstraints {
        const value: FormValueConstraints = {}
        for (const constraint of constraints) {
            this.applyValueConstraint(value, constraint)
        }
        return value
    }

    private mergeValueNodeShapeConstraints(property: FormPropertyShape, nodeShapeId: Term): void {
        const nodeShape = this.shacl.getNodeShape(nodeShapeId)
        if (!nodeShape) {
            return
        }
        const effectiveShape = this.shacl.resolveEffectiveNodeShape(nodeShape) || nodeShape
        // Value-only NodeShapes constrain the property value; they should not
        // create empty nested forms.
        for (const constraint of effectiveShape.constraints) {
            this.applyConstraint(property, constraint)
        }
    }

    private findValueNodeShapesByTargetObjectsOf(property: FormPropertyShape): Term[] {
        if (!property.writablePath) {
            return []
        }

        const locallyDeclared = new Set<string>([
            ...property.nestedNodeShapes.map(shape => termKey(shape)),
            ...property.nodeShapes.map(shape => termKey(shape)),
            ...this.composedValueNodeShapeTerms(property).map(shape => termKey(shape)),
        ])

        return this.shacl.findNodeShapesByTargetObjectsOf(property.writablePath)
            .filter(shape => !locallyDeclared.has(termKey(shape)))
    }

    private findValueNodeShapesByLogicalAlternatives(property: FormPropertyShape): Term[] {
        const shapes: Term[] = []
        for (const alternative of property.logicalAlternatives) {
            for (const branch of alternative.shapes) {
                shapes.push(...this.shacl.findNodeShapesByLogicalBranch(branch))
            }
        }
        return shapes.filter(shape => this.hasRenderableNodeShapeContent(shape))
    }

    private composedValueNodeShapeTerms(property: FormPropertyShape): Term[] {
        return property.nodeShapes.flatMap(nodeShapeId => {
            const nodeShape = this.shacl.getNodeShape(nodeShapeId)
            return nodeShape
                ? this.shacl.resolveEffectiveNodeShape(nodeShape).composedNodeShapes || []
                : []
        })
    }

    hasRenderableNodeShapeContent(nodeShapeId: Term, visited = new Set<string>()): boolean {
        const key = termKey(nodeShapeId)
        if (visited.has(key)) {
            return false
        }
        visited.add(key)

        const nodeShape = this.shacl.getNodeShape(nodeShapeId)
        if (!nodeShape) {
            return false
        }
        if (nodeShape.propertyShapes.length > 0) {
            return true
        }
        for (const composed of this.composedNodeShapes(nodeShape.constraints)) {
            if (this.hasRenderableNodeShapeContent(composed, visited)) {
                return true
            }
        }
        return false
    }

    private composedNodeShapes(constraints: ShaclConstraint[]): Term[] {
        const shapes: Term[] = []
        for (const constraint of constraints) {
            if (constraint.kind === 'node') {
                shapes.push(constraint.shape)
            } else if (constraint.kind === 'and') {
                shapes.push(...constraint.shapes)
            }
        }
        return this.uniqueTerms(shapes)
    }

    private logicalAlternatives(constraints: ShaclConstraint[]): FormLogicalAlternative[] {
        return constraints.flatMap(constraint =>
            constraint.kind === 'or' || constraint.kind === 'xone'
                ? [{ kind: constraint.kind, shapes: constraint.shapes }]
                : []
        )
    }

    private findAlternativePathLabel(path: NamedNode, siblings: ShaclPropertyShape[]): string {
        const sibling = this.findAlternativePathBranch(path, siblings)
        if (sibling) {
            const label = this.resolveLabel(sibling)
            if (label) {
                return label
            }
        }

        return this.shacl.getLabel(path, this.options.languages) || this.fallbackLabel(path)
    }

    private findAlternativePathBranch(path: NamedNode, siblings: ShaclPropertyShape[]): ShaclPropertyShape | undefined {
        for (const sibling of siblings) {
            if (!sibling.path) {
                continue
            }
            const siblingPredicate = getPredicatePath(sibling.path)
            if (siblingPredicate?.value === path.value) {
                return sibling
            }
        }
    }

    private createTargetObjectsOfAlternativeBranch(path: NamedNode, parent: ShaclPropertyShape): ShaclPropertyShape | undefined {
        if (!this.shacl.findNodeShapesByTargetObjectsOf(path).length) {
            return undefined
        }

        return {
            id: DataFactory.blankNode(`targetObjectsOf-${this.stableId(`${parent.id.termType}:${parent.id.value}:${path.value}`)}`),
            path: { kind: 'predicate', predicate: path },
            constraints: [],
            metadata: {
                names: [],
                labels: [],
                descriptions: [],
                messages: [],
                seeAlso: [],
                isDefinedBy: [],
                owlImports: [],
            },
        }
    }

    private hasAuthoringProjection(property: FormPropertyShape): boolean {
        return Boolean(
            property.nestedNodeShapes.length ||
            property.compatibleNodeShapes.length ||
            property.nodeShape ||
            property.logicalAlternatives.length ||
            property.datatype ||
            property.nodeKind ||
            property.class ||
            property.minLength !== undefined ||
            property.maxLength !== undefined ||
            property.minInclusive !== undefined ||
            property.maxInclusive !== undefined ||
            property.minExclusive !== undefined ||
            property.maxExclusive !== undefined ||
            property.pattern !== undefined ||
            property.shaclIn?.length ||
            property.languageIn?.length ||
            property.hasValue
        )
    }

    private getRenderableProperties(properties: FormPropertyShape[]): FormPropertyShape[] {
        const pathsCoveredByAlternative = new Set<string>()
        for (const property of properties) {
            for (const alternative of property.pathAlternatives || []) {
                pathsCoveredByAlternative.add(alternative.value)
            }
        }

        return properties.filter(property =>
            // Branch-specific properties are retained in pathAlternativeBranches
            // but hidden as separate siblings to avoid duplicate controls.
            !property.writablePath || !pathsCoveredByAlternative.has(property.writablePath.value)
        )
    }

    private resolveLabel(shape: ShaclNodeShape | ShaclPropertyShape): string | undefined {
        const literal = this.prioritizeLiteral([...shape.metadata.names, ...shape.metadata.labels])
        return literal?.value
    }

    private resolveDescription(shape: ShaclNodeShape | ShaclPropertyShape): Literal | undefined {
        return this.prioritizeLiteral(shape.metadata.descriptions)
    }

    private prioritizeLiteral(literals: Literal[]): Literal | undefined {
        let fallback: Literal | undefined
        for (const language of this.options.languages) {
            for (const literal of literals) {
                if (literal.language === language) {
                    return literal
                }
                if (!literal.language && !fallback) {
                    fallback = literal
                } else if (!fallback) {
                    fallback = literal
                }
            }
        }
        return fallback
    }

    private fallbackPropertyLabel(shape: ShaclPropertyShape): string {
        if (!shape.path) {
            return 'unknown'
        }
        const alternatives = getAlternativePredicatePaths(shape.path)
        if (alternatives?.length) {
            return alternatives.map(path => this.fallbackLabel(path)).join(' / ')
        }
        const predicate = getPredicatePath(shape.path)
        if (predicate) {
            return this.fallbackLabel(predicate)
        }
        return pathToString(shape.path)
    }

    private fallbackLabel(term: Term): string {
        let id = term.value
        for (const key in this.options.prefixes || {}) {
            const prefix = (this.options.prefixes || {})[key]
            const namespace = typeof prefix === 'string' ? prefix : (prefix as any)?.value
            if (namespace) {
                id = id.replace(namespace, '')
            }
        }
        if (/^https?:\/\//.test(id)) {
            return id.split(/[\/#]/).filter(Boolean).pop() || id
        }
        return id
    }

    private uniqueTerms(terms: Term[]): Term[] {
        return [...new Map(terms.map(term => [termKey(term), term])).values()]
    }


    private stableId(value: string): string {
        let hash = 0
        for (let i = 0; i < value.length; i++) {
            hash = ((hash << 5) - hash + value.charCodeAt(i)) | 0
        }
        return Math.abs(hash).toString(36)
    }
}
