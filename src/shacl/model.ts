import { Literal, NamedNode, Term } from '@rdfjs/types'

/**
 * Immutable semantic records for the SHACL shapes graph.
 *
 * These interfaces describe what the SHACL graph says, before any
 * form-generation policy or DOM rendering choices are applied.
 */
export interface ShaclNodeShape {
    id: Term
    targets: ShaclTarget[]
    propertyShapes: ShaclPropertyShape[]
    constraints: ShaclConstraint[]
    metadata: ShaclShapeMetadata
}

export interface ShaclPropertyShape {
    id: Term
    path?: ShaclPath
    constraints: ShaclConstraint[]
    metadata: ShaclShapeMetadata
}

export interface ShaclShapeMetadata {
    names: Literal[]
    labels: Literal[]
    descriptions: Literal[]
    messages: Literal[]
    /** rdfs:seeAlso: where to read more (non-validating documentation). */
    seeAlso: Term[]
    /** rdfs:isDefinedBy: the document or vocabulary that defines it (non-validating documentation). */
    isDefinedBy: Term[]
    order?: number
    group?: Term
    defaultValue?: Term
    /** dash:singleLine: false asks for a multi-line editor. */
    singleLine?: boolean
    /** dash:readonly: the value is shown but not edited. */
    readonly?: boolean
    /** oa:styleClass: a CSS class the host page styles. */
    cssClass?: string
    /** owl:imports: vocabularies whose class instances this shape's fields can offer. */
    owlImports: NamedNode[]
}

export type ShaclTarget =
    | { kind: 'class', class: NamedNode }
    | { kind: 'node', node: Term }
    | { kind: 'subjectsOf', predicate: NamedNode }
    | { kind: 'objectsOf', predicate: NamedNode }

/**
 * A property shape plus the node shapes through which it became effective.
 *
 * Provenance is retained so distinct PropertyShapes on the same path are not
 * collapsed unless they have the same semantic source identity.
 */
export interface ResolvedShaclPropertyShape {
    property: ShaclPropertyShape
    sourceShapes: Term[]
}

/** A node shape with the structure it gains from sh:and and node-level sh:node composition. */
export interface ResolvedShaclNodeShape {
    shape: ShaclNodeShape
    properties: ResolvedShaclPropertyShape[]
    composedNodeShapes: Term[]
    constraints: ShaclConstraint[]
    logicalConstraints: ShaclConstraint[]
}

// ---- SHACL constraints ----

/**
 * Supported SHACL Core constraints as semantic data.
 *
 * The union is intentionally compact: constraints are parsed once here and
 * later projected into form behavior only where the application has a
 * deterministic authoring interpretation.
 */
export type ShaclConstraint =
    | { kind: 'datatype', datatype: NamedNode }
    | { kind: 'nodeKind', nodeKind: NamedNode }
    | { kind: 'class', class: NamedNode }
    | { kind: 'node', shape: Term }
    | { kind: 'minCount', value: number }
    | { kind: 'maxCount', value: number }
    | { kind: 'minExclusive', value: Literal }
    | { kind: 'minInclusive', value: Literal }
    | { kind: 'maxExclusive', value: Literal }
    | { kind: 'maxInclusive', value: Literal }
    | { kind: 'minLength', value: number }
    | { kind: 'maxLength', value: number }
    | { kind: 'pattern', pattern: string, flags?: string }
    | { kind: 'languageIn', languages: string[] }
    | { kind: 'uniqueLang', value: boolean }
    | { kind: 'in', values: Term[] }
    | { kind: 'hasValue', value: Term }
    | { kind: 'equals', property: NamedNode }
    | { kind: 'disjoint', property: NamedNode }
    | { kind: 'lessThan', property: NamedNode }
    | { kind: 'lessThanOrEquals', property: NamedNode }
    | { kind: 'not', shape: Term }
    | { kind: 'and', shapes: Term[] }
    | { kind: 'or', shapes: Term[] }
    | { kind: 'xone', shapes: Term[] }
    | { kind: 'qualifiedValueShape', shape: Term, minCount?: number, maxCount?: number, disjoint?: boolean }
    | { kind: 'closed', value: boolean, ignoredProperties: NamedNode[] }

// ---- SHACL property paths ----

export type PredicatePath = { kind: 'predicate', predicate: NamedNode }
export type AlternativePath = { kind: 'alternative', paths: ShaclPath[] }
export type SequencePath = { kind: 'sequence', paths: ShaclPath[] }
export type InversePath = { kind: 'inverse', path: ShaclPath }
export type QuantifiedPath = {
    kind: 'zeroOrMore' | 'oneOrMore' | 'zeroOrOne',
    path: ShaclPath
}

export type ShaclPath =
    | PredicatePath
    | AlternativePath
    | SequencePath
    | InversePath
    | QuantifiedPath

export function isPredicatePath(path: ShaclPath): path is PredicatePath {
    return path.kind === 'predicate'
}

export function getPredicatePath(path: ShaclPath): NamedNode | undefined {
    return isPredicatePath(path) ? path.predicate : undefined
}

export function getAlternativePredicatePaths(path: ShaclPath): NamedNode[] | undefined {
    if (path.kind !== 'alternative') {
        return undefined
    }

    const predicates = path.paths.map(getPredicatePath)
    return predicates.every((predicate): predicate is NamedNode => predicate !== undefined)
        ? predicates
        : undefined
}

export function pathToString(path: ShaclPath): string {
    switch (path.kind) {
        case 'predicate':
            return path.predicate.value
        case 'alternative':
            return path.paths.map(pathToString).join(' | ')
        case 'sequence':
            return path.paths.map(pathToString).join(' / ')
        case 'inverse':
            return `^${pathToString(path.path)}`
        case 'zeroOrMore':
            return `${pathToString(path.path)}*`
        case 'oneOrMore':
            return `${pathToString(path.path)}+`
        case 'zeroOrOne':
            return `${pathToString(path.path)}?`
    }
}
