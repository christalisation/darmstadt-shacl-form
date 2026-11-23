import { Literal, NamedNode, Term } from '@rdfjs/types'
import { ShaclConstraint } from './constraint'
import { ShaclPath } from './path'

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
