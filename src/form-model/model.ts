import { Literal, NamedNode, Term } from '@rdfjs/types'
import { ShaclPath } from '../shacl'

/**
 * Form-oriented projection of supported SHACL semantics.
 *
 * These records describe definitions that can guide form construction. They do
 * not store runtime RDF data and do not represent DOM state.
 */
export interface FormValueConstraints {
    datatype?: NamedNode
    nodeKind?: NamedNode
    class?: NamedNode
    minLength?: number
    maxLength?: number
    minInclusive?: number
    maxInclusive?: number
    minExclusive?: number
    maxExclusive?: number
    pattern?: string
    shaclIn?: Term[]
    languageIn?: Term[]
    hasValue?: Term
}

export interface FormNodeShape {
    id: Term
    label: string
    description?: string
    messages: Literal[]
    seeAlso: Term[]
    isDefinedBy: Term[]
    targetClasses: NamedNode[]
    /** sh:targetNode values: the nodes this shape names, which a form can create with a fixed IRI. */
    targetNodes: Term[]
    /** owl:imports of the shape: vocabularies whose class instances the fields can offer. */
    owlImports: NamedNode[]
    valueConstraints: FormValueConstraints
    properties: FormPropertyShape[]
    composedNodeShapes: Term[]
    /** The shapes this shape names with its own sh:node (not those that come from sh:and). */
    referencedNodeShapes: Term[]
    logicalAlternatives: FormLogicalAlternative[]
}

export interface FormPropertyShape {
    id: Term
    label: string
    description?: Literal
    messages: Literal[]
    seeAlso: Term[]
    isDefinedBy: Term[]
    path?: ShaclPath
    writablePath?: NamedNode
    pathAlternatives?: NamedNode[]
    pathAlternativeLabels: Record<string, string>
    pathAlternativeBranches: Record<string, FormPropertyShape>
    group?: Term
    order?: number
    minCount?: number
    maxCount?: number
    minLength?: number
    maxLength?: number
    minInclusive?: number
    maxInclusive?: number
    minExclusive?: number
    maxExclusive?: number
    pattern?: string
    datatype?: NamedNode
    nodeKind?: NamedNode
    class?: NamedNode
    /** Primary value shape: the first sh:node value, or the shape found for sh:class. */
    nodeShape?: Term
    /** Every value shape the value must conform to (all sh:node values, sh:class-derived shape). */
    nodeShapes: Term[]
    /** Structural value shapes that can be rendered as nested forms. */
    nestedNodeShapes: Term[]
    /** Concrete authoring choices compatible with a referenced/base shape. */
    compatibleNodeShapes: Term[]
    /** All node-shape constraints relevant to this value, including value-only shapes. */
    valueNodeShapes: Term[]
    shaclIn?: Term[]
    languageIn?: Term[]
    defaultValue?: Term
    hasValue?: Term
    qualifiedValueShape?: Term
    /** dash:singleLine, dash:readonly, oa:styleClass, owl:imports: presentation hints carried by the shape. */
    singleLine?: boolean
    readonly?: boolean
    cssClass?: string
    owlImports: NamedNode[]
    logicalAlternatives: FormLogicalAlternative[]
    sourceShapes: Term[]
}

export interface FormLogicalAlternative {
    kind: 'or' | 'xone'
    shapes: Term[]
}

/** True when at least one constraint can drive a value editor. */
export function hasFormValueConstraints(constraints: FormValueConstraints): boolean {
    return Boolean(
        constraints.datatype ||
        constraints.nodeKind ||
        constraints.class ||
        constraints.minLength !== undefined ||
        constraints.maxLength !== undefined ||
        constraints.minInclusive !== undefined ||
        constraints.maxInclusive !== undefined ||
        constraints.minExclusive !== undefined ||
        constraints.maxExclusive !== undefined ||
        constraints.pattern !== undefined ||
        constraints.shaclIn?.length ||
        constraints.languageIn?.length ||
        constraints.hasValue
    )
}
