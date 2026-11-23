import { BlankNode as N3BlankNode, DataFactory, NamedNode as N3NamedNode, Quad, Store, StreamParser, Term as N3Term } from 'n3'
import { Literal, NamedNode, Term } from '@rdfjs/types'
import { Validator } from 'shacl-engine'
import shaclShacl from '../assets/shacl-shacl.ttl?raw'
import {
    FOAF_VOCAB, OWL_PREDICATE_IMPORTS, PREFIX_FOAF, PREFIX_RDF, PREFIX_RDFS, PREFIX_SHACL, PREFIX_SKOS, PRESENTATION_VOCAB,
    RDFS_VOCAB, RDF_PREDICATE_TYPE, RDF_VOCAB, SH, SHACL_OBJECT_NODE_SHAPE, SHACL_PREDICATE_NODE, SHACL_PREDICATE_PROPERTY,
    SHACL_PREDICATE_TARGET_CLASS, SKOS_VOCAB,
} from './namespace'
import { termKey } from '../rdf'
import { ResolvedShaclNodeShape, ResolvedShaclPropertyShape, ShaclConstraint, ShaclNodeShape, ShaclPath, ShaclPropertyShape, ShaclShapeMetadata, ShaclTarget } from './model'

export type NodeShapeTerm = N3NamedNode | N3BlankNode

/**
 * The SHACL shapes graph: an N3 store enriched with the operations the form needs.
 *
 * It answers questions about shapes (which node shapes exist, what a class is
 * described by, what the label of a shape is) and reads RDF lists. It has no
 * dependency on the DOM or on form generation.
 *
 * Derived data is kept to a minimum: the list and property-group indexes and the
 * parsed shapes. All of it is built on first read and dropped whenever a quad is
 * added or removed: every mutation of an N3 store goes through `addQuad` or
 * `removeQuad`, so overriding those two keeps it consistent.
 *
 * The parsed-shape cache was measured on 2026-11-23 (rml/core-io-adapted.ttl, 879
 * quads, 34 node shapes, compiling every shape from a cold store, median of 30 runs):
 * with the cache 9.2 ms and 39 + 57 shape parses; without it 21.9 ms and
 * 407 + 563 parses (2.4 times slower, because composition and the property-shape
 * lookup read the same shapes again). The rule fixed beforehand was "drop the cache
 * only if it stays within 2 times", so the cache stays.
 */
export class SHACLStore extends Store {
    /** The SHACL-SHACL specification graph, loaded once. */
    private static specStore: Store | null = null
    private static specPromise: Promise<Store> | null = null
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
            return this.parsePath(pathTerm)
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

        const parsed = this.parseNodeShape(id)
        this.nodeShapes.set(key, parsed)
        return parsed
    }

    getPropertyShape(id: Term): ShaclPropertyShape | undefined {
        const key = termKey(id)
        const cached = this.propertyShapes.get(key)
        if (cached) {
            return cached
        }

        try {
            const parsed = this.parsePropertyShapeIfPresent(id)
            if (parsed) {
                this.propertyShapes.set(key, parsed)
            }
            return parsed
        } catch (error) {
            console.warn(error)
            return undefined
        }
    }

    /**
     * Reads a node shape from the graph, without any cache. This is interpretation
     * only: which shapes are roots, which controls render and how data is authored
     * are decided elsewhere (`FormGenerator`).
     */
    parseNodeShape(id: Term): ShaclNodeShape {
        return {
            id,
            targets: this.parseTargets(id),
            propertyShapes: this.objectsOf(id, SH.property).map(property => this.parsePropertyShape(property)),
            constraints: this.parseConstraints(id),
            metadata: this.parseMetadata(id),
        }
    }

    parsePropertyShape(id: Term): ShaclPropertyShape {
        const pathTerm = this.singleObject(id, SH.path)
        return {
            id,
            path: pathTerm ? this.parsePath(pathTerm) : undefined,
            constraints: this.parseConstraints(id),
            metadata: this.parseMetadata(id),
        }
    }

    private parsePropertyShapeIfPresent(id: Term): ShaclPropertyShape | undefined {
        return this.singleObject(id, SH.path)
            ? this.parsePropertyShape(id)
            : undefined
    }

    private parseMetadata(id: Term): ShaclShapeMetadata {
        const names = [
            ...this.objectsOf(id, SH.name).map(term => this.requireLiteral(term, 'sh:name')),
        ]
        const labels = [
            ...this.objectsOf(id, SKOS_VOCAB.prefLabel).map(term => this.requireLiteral(term, 'skos:prefLabel')),
            ...this.objectsOf(id, RDFS_VOCAB.label).map(term => this.requireLiteral(term, 'rdfs:label')),
            ...this.objectsOf(id, FOAF_VOCAB.name).map(term => this.requireLiteral(term, 'foaf:name')),
        ]
        const descriptions = [
            ...this.objectsOf(id, SH.description).map(term => this.requireLiteral(term, 'sh:description')),
            ...this.objectsOf(id, RDFS_VOCAB.comment).map(term => this.requireLiteral(term, 'rdfs:comment')),
        ]
        // sh:message is validation-message metadata, not normal help text.
        const messages = [
            ...this.objectsOf(id, SH.message).map(term => this.requireLiteral(term, 'sh:message')),
        ]
        const order = this.readOptionalInteger(id, SH.order)
        const documentationLinks = (predicate: Term) => this.objectsOf(id, predicate)
            .filter(term => term.termType === 'NamedNode' || term.termType === 'Literal')

        return {
            names,
            labels,
            descriptions,
            messages,
            seeAlso: documentationLinks(RDFS_VOCAB.seeAlso),
            isDefinedBy: documentationLinks(RDFS_VOCAB.isDefinedBy),
            order,
            group: this.singleObject(id, SH.group),
            defaultValue: this.singleObject(id, SH.defaultValue),
            singleLine: this.readPresentationFlag(id, PRESENTATION_VOCAB.singleLine),
            readonly: this.readPresentationFlag(id, PRESENTATION_VOCAB.readonly),
            cssClass: this.objectsOf(id, PRESENTATION_VOCAB.styleClass).map(term => term.value).pop(),
            owlImports: this.objectsOf(id, OWL_PREDICATE_IMPORTS).filter((term): term is NamedNode => term.termType === 'NamedNode'),
        }
    }

    private parseTargets(id: Term): ShaclTarget[] {
        const targets: ShaclTarget[] = []
        for (const value of this.objectsOf(id, SH.targetClass)) {
            targets.push({ kind: 'class', class: this.requireNamedNode(value, 'sh:targetClass') })
        }
        for (const value of this.objectsOf(id, SH.targetNode)) {
            targets.push({ kind: 'node', node: value })
        }
        for (const value of this.objectsOf(id, SH.targetSubjectsOf)) {
            targets.push({ kind: 'subjectsOf', predicate: this.requireNamedNode(value, 'sh:targetSubjectsOf') })
        }
        for (const value of this.objectsOf(id, SH.targetObjectsOf)) {
            targets.push({ kind: 'objectsOf', predicate: this.requireNamedNode(value, 'sh:targetObjectsOf') })
        }
        return targets
    }

    private parseConstraints(id: Term): ShaclConstraint[] {
        const constraints: ShaclConstraint[] = []
        const datatype = this.singleObject(id, SH.datatype)
        if (datatype) constraints.push({ kind: 'datatype', datatype: this.requireNamedNode(datatype, 'sh:datatype') })

        const nodeKind = this.singleObject(id, SH.nodeKind)
        if (nodeKind) constraints.push({ kind: 'nodeKind', nodeKind: this.requireNamedNode(nodeKind, 'sh:nodeKind') })

        const classConstraint = this.singleObject(id, SH.class)
        if (classConstraint) constraints.push({ kind: 'class', class: this.requireNamedNode(classConstraint, 'sh:class') })

        // sh:node, sh:not, sh:and, sh:or and sh:xone may each have several
        // values on one shape; every value is an independent constraint.
        for (const node of this.objectsOf(id, SH.node)) {
            constraints.push({ kind: 'node', shape: node })
        }

        this.pushIntegerConstraint(constraints, id, SH.minCount, 'minCount')
        this.pushIntegerConstraint(constraints, id, SH.maxCount, 'maxCount')
        this.pushLiteralConstraint(constraints, id, SH.minExclusive, 'minExclusive')
        this.pushLiteralConstraint(constraints, id, SH.minInclusive, 'minInclusive')
        this.pushLiteralConstraint(constraints, id, SH.maxExclusive, 'maxExclusive')
        this.pushLiteralConstraint(constraints, id, SH.maxInclusive, 'maxInclusive')
        this.pushIntegerConstraint(constraints, id, SH.minLength, 'minLength')
        this.pushIntegerConstraint(constraints, id, SH.maxLength, 'maxLength')

        const pattern = this.singleObject(id, SH.pattern)
        if (pattern) {
            const flags = this.singleLiteral(id, SH.flags)?.value
            constraints.push({ kind: 'pattern', pattern: this.requireLiteral(pattern, 'sh:pattern').value, flags })
        }

        const languageIn = this.singleObject(id, SH.languageIn)
        if (languageIn) {
            constraints.push({
                kind: 'languageIn',
                languages: this.getList(languageIn).map(term => this.requireLiteral(term, 'sh:languageIn member').value),
            })
        }

        const uniqueLang = this.singleObject(id, SH.uniqueLang)
        if (uniqueLang) constraints.push({ kind: 'uniqueLang', value: this.parseBoolean(uniqueLang, 'sh:uniqueLang') })

        const shIn = this.singleObject(id, SH.in)
        if (shIn) constraints.push({ kind: 'in', values: this.getList(shIn) })

        for (const value of this.objectsOf(id, SH.hasValue)) {
            constraints.push({ kind: 'hasValue', value })
        }

        this.pushPropertyPairConstraint(constraints, id, SH.equals, 'equals')
        this.pushPropertyPairConstraint(constraints, id, SH.disjoint, 'disjoint')
        this.pushPropertyPairConstraint(constraints, id, SH.lessThan, 'lessThan')
        this.pushPropertyPairConstraint(constraints, id, SH.lessThanOrEquals, 'lessThanOrEquals')

        for (const not of this.objectsOf(id, SH.not)) {
            constraints.push({ kind: 'not', shape: not })
        }

        this.pushShapeListConstraint(constraints, id, SH.and, 'and')
        this.pushShapeListConstraint(constraints, id, SH.or, 'or')
        this.pushShapeListConstraint(constraints, id, SH.xone, 'xone')

        const qualifiedShape = this.singleObject(id, SH.qualifiedValueShape)
        if (qualifiedShape) {
            constraints.push({
                kind: 'qualifiedValueShape',
                shape: qualifiedShape,
                minCount: this.readOptionalInteger(id, SH.qualifiedMinCount),
                maxCount: this.readOptionalInteger(id, SH.qualifiedMaxCount),
                disjoint: this.readOptionalBoolean(id, SH.qualifiedValueShapesDisjoint),
            })
        }

        const closed = this.singleObject(id, SH.closed)
        if (closed) {
            const ignoredHead = this.singleObject(id, SH.ignoredProperties)
            const ignoredProperties = ignoredHead
                ? this.getList(ignoredHead).map(term => this.requireNamedNode(term, 'sh:ignoredProperties member'))
                : []
            constraints.push({ kind: 'closed', value: this.parseBoolean(closed, 'sh:closed'), ignoredProperties })
        }

        return constraints
    }

    private pushIntegerConstraint(constraints: ShaclConstraint[], id: Term, predicate: NamedNode, kind: 'minCount' | 'maxCount' | 'minLength' | 'maxLength'): void {
        const value = this.readOptionalInteger(id, predicate)
        if (value !== undefined) {
            constraints.push({ kind, value } as ShaclConstraint)
        }
    }

    private pushLiteralConstraint(constraints: ShaclConstraint[], id: Term, predicate: NamedNode, kind: 'minExclusive' | 'minInclusive' | 'maxExclusive' | 'maxInclusive'): void {
        const term = this.singleObject(id, predicate)
        if (term) {
            constraints.push({ kind, value: this.requireLiteral(term, `sh:${kind}`) } as ShaclConstraint)
        }
    }

    private pushPropertyPairConstraint(constraints: ShaclConstraint[], id: Term, predicate: NamedNode, kind: 'equals' | 'disjoint' | 'lessThan' | 'lessThanOrEquals'): void {
        for (const term of this.objectsOf(id, predicate)) {
            constraints.push({ kind, property: this.requireNamedNode(term, `sh:${kind}`) } as ShaclConstraint)
        }
    }

    private pushShapeListConstraint(constraints: ShaclConstraint[], id: Term, predicate: NamedNode, kind: 'and' | 'or' | 'xone'): void {
        for (const head of this.objectsOf(id, predicate)) {
            constraints.push({ kind, shapes: this.getList(head) } as ShaclConstraint)
        }
    }

    /** A presentation hint: true only for the literal "true"; anything else, or no value, is not an error (unlike a SHACL constraint). */
    private readPresentationFlag(id: Term, predicate: NamedNode): boolean | undefined {
        const terms = this.objectsOf(id, predicate)
        return terms.length ? terms[terms.length - 1].value === 'true' : undefined
    }

    private readOptionalInteger(id: Term, predicate: NamedNode): number | undefined {
        const term = this.singleObject(id, predicate)
        if (!term) return undefined

        const value = Number.parseInt(this.requireLiteral(term, predicate.value).value, 10)
        if (!Number.isInteger(value)) {
            throw new Error(`${predicate.value} must be an integer literal.`)
        }
        return value
    }

    private readOptionalBoolean(id: Term, predicate: NamedNode): boolean | undefined {
        const term = this.singleObject(id, predicate)
        return term ? this.parseBoolean(term, predicate.value) : undefined
    }

    private parseBoolean(term: Term, label: string): boolean {
        const literal = this.requireLiteral(term, label)
        if (literal.value === 'true' || literal.value === '1') return true
        if (literal.value === 'false' || literal.value === '0') return false
        throw new Error(`${label} must be a boolean literal.`)
    }

    private requireNamedNode(term: Term, label: string): NamedNode {
        if (term.termType !== 'NamedNode') {
            throw new Error(`${label} must be an IRI.`)
        }
        return term
    }

    private requireLiteral(term: Term, label: string): Literal {
        if (term.termType !== 'Literal') {
            throw new Error(`${label} must be a literal.`)
        }
        return term
    }

    // ---- Property paths ----

    parsePath(term: Term, visited = new Set<string>()): ShaclPath {
        if (term.termType === 'NamedNode') {
            return { kind: 'predicate', predicate: term as NamedNode }
        }

        const key = `${term.termType}:${term.value}`
        if (visited.has(key)) {
            throw new Error(`Recursive SHACL property path at ${key}.`)
        }
        visited.add(key)

        const sequenceItems = this.getList(term)
        if (sequenceItems.length > 0 && this.objectsOf(term, RDF_VOCAB.first).length > 0) {
            return {
                kind: 'sequence',
                paths: sequenceItems.map(item => this.parsePath(item, visited)),
            }
        }

        const alternativeHead = this.singleObject(term, SH.alternativePath)
        if (alternativeHead) {
            return {
                kind: 'alternative',
                paths: this.getList(alternativeHead).map(item => this.parsePath(item, visited)),
            }
        }

        const inverse = this.singleObject(term, SH.inversePath)
        if (inverse) {
            return { kind: 'inverse', path: this.parsePath(inverse, visited) }
        }

        const zeroOrMore = this.singleObject(term, SH.zeroOrMorePath)
        if (zeroOrMore) {
            return { kind: 'zeroOrMore', path: this.parsePath(zeroOrMore, visited) }
        }

        const oneOrMore = this.singleObject(term, SH.oneOrMorePath)
        if (oneOrMore) {
            return { kind: 'oneOrMore', path: this.parsePath(oneOrMore, visited) }
        }

        const zeroOrOne = this.singleObject(term, SH.zeroOrOnePath)
        if (zeroOrOne) {
            return { kind: 'zeroOrOne', path: this.parsePath(zeroOrOne, visited) }
        }

        throw new Error(`Unsupported or malformed SHACL property path at ${key}.`)
    }

    // ---- 4. Composition of shapes ----

    /*
     * `sh:and` and node-level `sh:node` contribute requirements to the same focus
     * node. Property-level `sh:node` is not resolved here; it remains a constraint
     * on the property's value node and is projected by the FormGenerator.
     */

    resolveEffectiveNodeShape(shape: ShaclNodeShape): ResolvedShaclNodeShape {
        const resolved = this.composeNodeShape(shape, [shape.id], new Set<string>())

        return {
            shape,
            properties: this.dedupeResolvedProperties(resolved.properties),
            composedNodeShapes: this.uniqueTerms(resolved.composedNodeShapes),
            constraints: resolved.constraints,
            logicalConstraints: resolved.constraints.filter(constraint =>
                constraint.kind === 'or' ||
                constraint.kind === 'xone' ||
                constraint.kind === 'not'
            ),
        }
    }

    private composeNodeShape(shape: ShaclNodeShape, sourceShapes: Term[], visited: Set<string>): {
        properties: ResolvedShaclPropertyShape[]
        composedNodeShapes: Term[]
        constraints: ShaclConstraint[]
    } {
        const key = termKey(shape.id)
        if (visited.has(key)) {
            return { properties: [], composedNodeShapes: [], constraints: [] }
        }
        visited.add(key)

        const properties: ResolvedShaclPropertyShape[] = shape.propertyShapes.map(property => ({
            property,
            sourceShapes,
        }))
        const composedNodeShapes: Term[] = []
        const constraints: ShaclConstraint[] = shape.constraints.filter(constraint =>
            constraint.kind !== 'and' &&
            constraint.kind !== 'node'
        )

        for (const constraint of shape.constraints) {
            if (constraint.kind === 'and') {
                for (const member of constraint.shapes) {
                    const propertyShape = this.getPropertyShape(member)
                    if (propertyShape?.path) {
                        properties.push({
                            property: propertyShape,
                            sourceShapes: [...sourceShapes, member],
                        })
                        continue
                    }

                    const nodeShape = this.getNodeShape(member)
                    if (nodeShape) {
                        // sh:and means every branch applies to the same focus node.
                        composedNodeShapes.push(member)
                        const nested = this.composeNodeShape(nodeShape, [...sourceShapes, member], new Set(visited))
                        properties.push(...nested.properties)
                        composedNodeShapes.push(...nested.composedNodeShapes)
                        constraints.push(...nested.constraints)
                    }
                }
            } else if (constraint.kind === 'node') {
                const nodeShape = this.getNodeShape(constraint.shape)
                if (nodeShape) {
                    // NodeShape-level sh:node is same-focus composition, not a nested RDF node.
                    composedNodeShapes.push(constraint.shape)
                    const nested = this.composeNodeShape(nodeShape, [...sourceShapes, constraint.shape], new Set(visited))
                    properties.push(...nested.properties)
                    composedNodeShapes.push(...nested.composedNodeShapes)
                    constraints.push(...nested.constraints)
                }
            }
        }

        return { properties, composedNodeShapes, constraints }
    }

    private dedupeResolvedProperties(properties: ResolvedShaclPropertyShape[]): ResolvedShaclPropertyShape[] {
        const seen = new Set<string>()
        const result: ResolvedShaclPropertyShape[] = []

        for (const property of properties) {
            // Do not merge distinct PropertyShapes merely because they share a path.
            const key = [
                termKey(property.property.id),
                ...property.sourceShapes.map(shape => termKey(shape)),
            ].join('|')
            if (!seen.has(key)) {
                seen.add(key)
                result.push(property)
            }
        }

        return result
    }


    // ---- 5. Validation of the shapes graph ----

    private static async getShaclShacl(): Promise<Store> {
        if (SHACLStore.specStore) {
            return SHACLStore.specStore
        }
        if (SHACLStore.specPromise) {
            return SHACLStore.specPromise
        }

        SHACLStore.specPromise = new Promise((resolve, reject) => {
            const spec = new Store()
            const parser = new StreamParser()
            parser.on('data', (quad) => spec.add(quad))
            parser.on('end', () => {
                SHACLStore.specStore = spec
                resolve(spec)
            })
            parser.on('error', reject)
            parser.write(shaclShacl)
            parser.end()
        })

        return SHACLStore.specPromise
    }

    /**
     * Checks this shapes graph against SHACL-SHACL (the SHACL specification's own
     * shapes for shapes graphs). The report is the shacl-engine validation report.
     */
    async validateShapes(): Promise<any> {
        const spec = await SHACLStore.getShaclShacl()
        const validator = new Validator(spec, { details: true, factory: DataFactory })
        return await validator.validate({ dataset: this })
    }

    /** A readable list of the violations of a report returned by `validateShapes`. */
    static formatReport(report: any): string {
        if (!report.results?.length) {
            return '- The shapes graph does not conform, but the validator returned no result details.'
        }

        return report.results
            .map((result: any) => `- ${SHACLStore.formatResult(result)}`)
            .join('\n')
    }

    private static formatResult(result: any): string {
        const message = result.message?.length
            ? result.message.map((message: any) => message.value).join(', ')
            : 'SHACL-SHACL validation error'

        const details = [
            SHACLStore.formatDetail('focus', SHACLStore.formatTerm(result.focusNode?.term)),
            SHACLStore.formatDetail('path', SHACLStore.formatPath(result.path)),
            SHACLStore.formatDetail('component', SHACLStore.formatTerm(result.constraintComponent)),
            SHACLStore.formatDetail('shape', SHACLStore.formatTerm(result.shape?.ptr?.term)),
            SHACLStore.formatDetail('value', SHACLStore.formatTerm(result.value?.term)),
        ].filter(Boolean)

        return details.length ? `${message} (${details.join('; ')})` : message
    }

    private static formatDetail(label: string, value?: string): string | undefined {
        return value ? `${label}: ${value}` : undefined
    }

    private static formatTerm(term: any): string | undefined {
        if (!term) {
            return undefined
        }
        if (term.termType === 'Literal') {
            const language = term.language ? `@${term.language}` : ''
            const datatype = term.datatype?.value ? `^^${term.datatype.value}` : ''
            return `"${term.value}"${language || datatype}`
        }
        if (term.termType === 'BlankNode') {
            return `_:${term.value}`
        }
        return term.value || term.id
    }

    private static formatPath(path: any[] | undefined): string | undefined {
        if (!path?.length) {
            return undefined
        }

        return path.map(step => {
            const predicates = step.predicates
                ?.map((predicate: any) => SHACLStore.formatTerm(predicate))
                .filter(Boolean)
                .join('|')
            return predicates || step.quantifier
        }).filter(Boolean).join('/')
    }

    // ---- Helpers ----

    private objectsOf(subject: Term, predicate: Term | string): Term[] {
        return this.getObjects(subject, predicate, null)
    }

    /** The only object of a predicate; several objects are an error (the graph is not valid SHACL). */
    private singleObject(subject: Term, predicate: Term | string): Term | undefined {
        const objects = this.objectsOf(subject, predicate)
        if (objects.length > 1) {
            const predicateId = typeof predicate === 'string' ? predicate : predicate.value
            throw new Error(`Expected at most one object for predicate <${predicateId}>, but found ${objects.length}.`)
        }
        return objects[0]
    }

    private singleLiteral(subject: Term, predicate: Term | string): Literal | undefined {
        const object = this.singleObject(subject, predicate)
        if (!object) {
            return undefined
        }
        if (object.termType !== 'Literal') {
            const predicateId = typeof predicate === 'string' ? predicate : predicate.value
            throw new Error(`Expected a literal for predicate <${predicateId}>, but found ${object.termType}.`)
        }
        return object as Literal
    }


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
