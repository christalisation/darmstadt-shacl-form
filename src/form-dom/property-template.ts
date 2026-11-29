import { BlankNode, Literal, NamedNode, DataFactory } from 'n3'
import { Term } from '@rdfjs/types'
import { Config } from '../config'
import { removePrefixes } from '../util'
import { ShaclNode } from './node'
import { ShaclPath } from '../shacl'
import { FormPropertyShape, FormValueConstraints, hasFormValueConstraints } from '../form-model/model'

/**
 * DOM-form rendering adapter for a FormPropertyShape.
 *
 * Themes, plugins and ShaclProperty consume this object (it is part of the
 * public plugin API). Every form semantic comes from the FormPropertyShape it
 * is built from: nothing here reads the shapes graph.
 */
export class ShaclPropertyTemplate {
    id: Term | undefined
    parent: ShaclNode
    label = ''
    name: Literal | undefined
    description: Literal | undefined
    path: string | undefined
    pathExpression: ShaclPath | undefined
    pathAlternatives: string[] | undefined
    pathAlternativeLabels: Record<string, string> = {}
    pathAlternativeBranches: Record<string, FormPropertyShape> = {}
    node: NamedNode | BlankNode | undefined
    class: NamedNode | undefined
    minCount: number | undefined
    maxCount: number | undefined
    minLength: number | undefined
    maxLength: number | undefined
    minInclusive: number | undefined
    maxInclusive: number | undefined
    minExclusive: number | undefined
    maxExclusive: number | undefined
    singleLine: boolean | undefined
    readonly: boolean | undefined
    cssClass: string | undefined
    defaultValue: Term | undefined
    pattern: string | undefined
    order: number | undefined
    nodeKind: NamedNode | undefined
    shaclInValues: Term[] | undefined
    shaclOr: Term[] | undefined
    shaclXone: Term[] | undefined
    languageIn: Term[] | undefined
    datatype: NamedNode | undefined
    hasValue: Term | undefined
    qualifiedValueShape: Term | undefined
    owlImports: NamedNode[] = []

    config: Config
    /** Structural node shapes rendered as nested resource forms. */
    extendedShapes: Array<NamedNode | BlankNode>  = []
    /** All node-shape constraints relevant to this property value, including value-only shapes. */
    valueNodeShapes: Array<NamedNode | BlankNode>  = []

    constructor(formShape: FormPropertyShape, parent: ShaclNode, config: Config) {
        this.id = formShape.id
        this.parent = parent
        this.config = config
        this.applyFormPropertyShape(formShape)
    }

    /** Copies the form semantics of a FormPropertyShape into the fields themes and plugins read. */
    private applyFormPropertyShape(shape: FormPropertyShape): void {
        this.id = shape.id
        this.label = shape.label
        this.description = shape.description as Literal | undefined
        this.pathExpression = shape.path
        this.path = shape.writablePath?.value || shape.pathAlternatives?.[0]?.value
        this.pathAlternatives = shape.pathAlternatives?.map(path => path.value)
        this.pathAlternativeLabels = { ...shape.pathAlternativeLabels }
        this.pathAlternativeBranches = { ...shape.pathAlternativeBranches }
        const nodeShape = shape.compatibleNodeShapes.length === 1
            ? shape.compatibleNodeShapes[0]
            : shape.nodeShape
        this.node = nodeShape ? toNodeShapeReference(nodeShape) : undefined
        this.datatype = shape.datatype as NamedNode | undefined
        this.nodeKind = shape.nodeKind as NamedNode | undefined
        this.class = shape.class as NamedNode | undefined
        this.minCount = shape.minCount
        this.maxCount = shape.maxCount
        this.minLength = shape.minLength
        this.maxLength = shape.maxLength
        this.minInclusive = shape.minInclusive
        this.maxInclusive = shape.maxInclusive
        this.minExclusive = shape.minExclusive
        this.maxExclusive = shape.maxExclusive
        this.pattern = shape.pattern
        this.order = shape.order
        this.defaultValue = shape.defaultValue
        this.singleLine = shape.singleLine
        this.readonly = shape.readonly
        this.cssClass = shape.cssClass
        this.owlImports = [...shape.owlImports] as NamedNode[]
        this.hasValue = shape.hasValue
        this.qualifiedValueShape = shape.qualifiedValueShape
        this.shaclInValues = shape.shaclIn ? [...shape.shaclIn] : undefined
        this.languageIn = shape.languageIn ? [...shape.languageIn] : undefined
        const nestedNodeShapes = shape.compatibleNodeShapes.length === 1
            ? shape.compatibleNodeShapes
            : shape.nestedNodeShapes
        this.extendedShapes = nestedNodeShapes
            .flatMap(node => {
                const reference = toNodeShapeReference(node)
                return reference ? [reference] : []
            })
        this.valueNodeShapes = shape.valueNodeShapes
            .flatMap(node => {
                const reference = toNodeShapeReference(node)
                return reference ? [reference] : []
            })
        this.shaclOr = shape.logicalAlternatives.find(alternative => alternative.kind === 'or')?.shapes
        this.shaclXone = shape.logicalAlternatives.find(alternative => alternative.kind === 'xone')?.shapes
        if (shape.logicalAlternatives.length > 1) {
            // A value editor can follow one branch list only. The other logical
            // constraints stay in the Form Shape and are enforced by validation.
            console.warn(`property shape ${shape.id.value} has ${shape.logicalAlternatives.length} sh:or/sh:xone constraints; the form offers the branches of the first ${this.shaclOr ? 'sh:or' : 'sh:xone'} only, the others are checked by SHACL validation`)
        }

        if (!this.label && this.pathAlternatives?.length) {
            this.label = this.pathAlternatives.map(path => removePrefixes(path, this.config.prefixes)).join(' / ')
        } else if (!this.label) {
            this.label = this.path ? removePrefixes(this.path, this.config.prefixes) : 'unknown'
        }
    }

    getPathLabel(path: string): string {
        return this.pathAlternativeLabels[path] || removePrefixes(path, this.config.prefixes)
    }

    /**
     * Authoring projection for a concrete branch of sh:alternativePath.
     * Returns undefined when the loaded shapes graph does not provide a
     * branch-specific FormPropertyShape for the requested path.
     */
    createTemplateForAlternativePath(path: string): ShaclPropertyTemplate | undefined {
        const branchShape = this.pathAlternativeBranches[path]
        if (branchShape) {
            const template = new ShaclPropertyTemplate(branchShape, this.parent, this.config)
            template.path = path
            template.pathExpression = branchShape.path || template.pathExpression
            template.minCount = this.minCount
            template.maxCount = this.maxCount
            return template
        }

        return undefined
    }

    createTemplateForLogicalOption(option: Term, fallbackLabel = 'Alternative'): ShaclPropertyTemplate | undefined {
        const nodeShape = this.config.formGenerator.getNodeShape(option)
        const nodeShapeReference = toNodeShapeReference(option)
        if (nodeShape && nodeShape.properties.length > 0 && nodeShapeReference) {
            const template = this.cloneForLogicalOption()
            template.node = nodeShapeReference
            template.extendedShapes = [nodeShapeReference]
            template.ensureLogicalOptionLabel(fallbackLabel)
            template.path = this.path
            template.pathExpression = this.pathExpression
            return template
        }
        if (nodeShape && nodeShape.properties.length === 0 && hasFormValueConstraints(nodeShape.valueConstraints)) {
            const template = this.cloneForLogicalOption()
            template.applyFormValueConstraints(nodeShape.valueConstraints)
            template.ensureLogicalOptionLabel(fallbackLabel)
            template.path = this.path
            template.pathExpression = this.pathExpression
            return template
        }

        const propertyShape = this.config.formGenerator.getPropertyShape(option)
        if (propertyShape) {
            const template = this.cloneForLogicalOption()
            template.applyFormPropertyShape(propertyShape)
            template.path = this.path
            template.pathExpression = this.pathExpression
            template.pathAlternatives = this.pathAlternatives ? [...this.pathAlternatives] : undefined
            template.pathAlternativeLabels = { ...this.pathAlternativeLabels }
            template.ensureLogicalOptionLabel(fallbackLabel)
            return template
        }
        return undefined
    }

    private cloneForLogicalOption(): ShaclPropertyTemplate {
        const template = this.clone()
        template.label = ''
        template.name = undefined
        template.node = undefined
        template.class = undefined
        template.path = undefined
        template.pathExpression = undefined
        template.pathAlternatives = undefined
        template.pathAlternativeLabels = {}
        template.pathAlternativeBranches = {}
        template.extendedShapes = []
        template.valueNodeShapes = []
        template.shaclOr = undefined
        template.shaclXone = undefined
        return template
    }

    private ensureLogicalOptionLabel(fallbackLabel: string): void {
        if (this.label && this.label !== 'unknown') {
            return
        }
        if (this.node) {
            const nodeLabel = this.config.formGenerator.getNodeShape(this.node)?.label
            if (nodeLabel) {
                this.label = nodeLabel
                return
            }
        }
        if (this.pathAlternatives?.length) {
            this.label = this.pathAlternatives.map(path => this.getPathLabel(path)).join(' / ')
            return
        }
        if (this.path) {
            this.label = removePrefixes(this.path, this.config.prefixes)
            return
        }
        this.label = fallbackLabel
    }

    private applyFormValueConstraints(constraints: FormValueConstraints): void {
        this.datatype = constraints.datatype as NamedNode | undefined
        this.nodeKind = constraints.nodeKind as NamedNode | undefined
        this.class = constraints.class as NamedNode | undefined
        this.minLength = constraints.minLength
        this.maxLength = constraints.maxLength
        this.minInclusive = constraints.minInclusive
        this.maxInclusive = constraints.maxInclusive
        this.minExclusive = constraints.minExclusive
        this.maxExclusive = constraints.maxExclusive
        this.pattern = constraints.pattern
        this.shaclInValues = constraints.shaclIn ? [...constraints.shaclIn] : undefined
        this.languageIn = constraints.languageIn ? [...constraints.languageIn] : undefined
        this.hasValue = constraints.hasValue
    }

    clone(): ShaclPropertyTemplate {
        const copy = Object.assign(Object.create(Object.getPrototypeOf(this)), this) as ShaclPropertyTemplate
        // arrays are not cloned but referenced, so create them manually
        copy.extendedShapes = [ ...this.extendedShapes ]
        copy.valueNodeShapes = [ ...this.valueNodeShapes ]
        copy.owlImports = [ ...this.owlImports ]
        if (this.languageIn) {
            copy.languageIn = [ ...this.languageIn ]
        }
        if (this.pathAlternatives) {
            copy.pathAlternatives = [ ...this.pathAlternatives ]
        }
        copy.pathAlternativeLabels = { ...this.pathAlternativeLabels }
        copy.pathAlternativeBranches = { ...this.pathAlternativeBranches }
        if (this.shaclOr) {
            copy.shaclOr = [ ...this.shaclOr ]
        }
        if (this.shaclXone) {
            copy.shaclXone = [ ...this.shaclXone ]
        }
        return copy
    }
}

function toNodeShapeReference(term: Term): NamedNode | BlankNode | undefined {
    if (term.termType === 'NamedNode') {
        return DataFactory.namedNode(term.value)
    }
    if (term.termType === 'BlankNode') {
        return DataFactory.blankNode(term.value)
    }
    return undefined
}
