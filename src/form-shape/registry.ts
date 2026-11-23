import { Literal, NamedNode, Term } from '@rdfjs/types'
import { termKey } from '../rdf'
import { ShaclShapeRegistry } from '../shacl'
import { FormShapeCompiler } from './compiler'
import { FormNodeShape, FormPropertyShape } from './model'
import { QuadSource } from '../rdf'
import { RDF_PREDICATE_TYPE, SHACL_OBJECT_IRI } from '../shacl/namespace'

/**
 * Lazy cache of compiled FormNodeShapes.
 *
 * The registry contains every compilable NodeShape; root-selection policy must
 * not remove shapes from this cache because nested/logical resolution depends
 * on the full set.
 */
export class FormShapeRegistry {
    private readonly cache = new Map<string, FormNodeShape>()
    private readonly propertyCache = new Map<string, FormPropertyShape>()

    constructor(
        private readonly compiler: FormShapeCompiler,
        private readonly shaclShapes: ShaclShapeRegistry,
    ) {}

    getNodeShape(id: Term): FormNodeShape | undefined {
        const key = termKey(id)
        const cached = this.cache.get(key)
        if (cached) {
            return cached
        }

        const semanticShape = this.shaclShapes.getNodeShape(id)
        if (!semanticShape) {
            return undefined
        }

        const formShape = this.compiler.compileNodeShape(semanticShape)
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

        for (const nodeShape of this.shaclShapes.getNodeShapeSubjects()) {
            const formShape = this.getNodeShape(nodeShape)
            const property = formShape?.properties.find(property => termKey(property.id) === key)
            if (property) {
                this.propertyCache.set(key, property)
                return property
            }
        }

        try {
            const semanticProperty = this.shaclShapes.parsePropertyShape(propertyShape)
            const property = this.compiler.compilePropertyShape(semanticProperty)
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
        const baseClasses = this.shaclShapes.getTargetClasses(baseShape)
        if (baseClasses.length === 0) {
            return []
        }

        const candidates: Term[] = []
        for (const candidateSubject of this.shaclShapes.getNodeShapeSubjects()) {
            if (termKey(candidateSubject) === termKey(baseShape)) {
                continue
            }
            const candidate = this.shaclShapes.getNodeShape(candidateSubject)
            const candidateClasses = candidate?.targets.flatMap(target => target.kind === 'class' ? [target.class] : []) || []
            if (candidateClasses.some(candidateClass =>
                // A compatible shape is a more specific choice (proper subclass).
                // A shape that targets the very same class is another view of the
                // base shape, not an alternative to it.
                baseClasses.some(baseClass => !candidateClass.equals(baseClass) && this.shaclShapes.isSubclassOf(candidateClass, baseClass))
            )) {
                candidates.push(candidateSubject)
            }
        }
        return candidates
    }

    /** The property shapes of a node shape that the form renders, in order. */
    getRenderablePropertyShapeTerms(nodeShape: Term): Term[] {
        return this.getNodeShape(nodeShape)?.properties.map(property => property.id) || []
    }

    hasRenderableNodeShapeContent(nodeShape: Term): boolean {
        return Boolean(this.getNodeShape(nodeShape)?.properties.length)
    }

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

    clear(): void {
        this.cache.clear()
        this.propertyCache.clear()
    }

}
