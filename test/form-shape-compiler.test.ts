import { describe, expect, it } from 'vitest'
import { DataFactory, Parser, Store } from 'n3'
import { readFileSync } from 'node:fs'
import { Validator } from 'shacl-engine'
import { RdfReader } from '../src/rdf'
import { ShaclNodeShape, ShaclParser, ShaclShapeResolver } from '../src/shacl'
import { FormShapeCompiler } from '../src/form-shape'

const EX = 'http://example.org/'
const RML = 'http://w3id.org/rml/'

function storeFromTurtle(turtle: string): Store {
    const parser = new Parser()
    const prelude = `
        @prefix ex: <${EX}> .
        @prefix sh: <http://www.w3.org/ns/shacl#> .
        @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
        @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
        @prefix skos: <http://www.w3.org/2004/02/skos/core#> .
    `
    return new Store(parser.parse(`${prelude}\n${turtle}`))
}

function rmlStore(): Store {
    const turtle = [
        'rml/core-authoring.ttl',
        'rml/io.ttl',
        'rml/authoring-overlay.ttl',
    ]
        .map(path => readFileSync(path, 'utf8'))
        .join('\n\n')

    return new Store(new Parser().parse(turtle))
}

function compilerFor(store: Store): {
    compile: (iri: string) => ReturnType<FormShapeCompiler['compileNodeShape']>,
} {
    const parser = new ShaclParser(new RdfReader(store))
    const cache = new Map<string, ShaclNodeShape>()
    const resolveNodeShape = (id: any) => {
        if (cache.has(id.value)) {
            return cache.get(id.value)
        }
        if (store.countQuads(id, DataFactory.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'), DataFactory.namedNode('http://www.w3.org/ns/shacl#NodeShape'), null) === 0) {
            return undefined
        }
        const parsed = parser.parseNodeShape(id)
        cache.set(id.value, parsed)
        return parsed
    }
    const compiler = new FormShapeCompiler({
        languages: ['en', ''],
        prefixes: { ex: EX },
        resolveNodeShape,
        shapeResolver: new ShaclShapeResolver({
            resolveNodeShape,
            resolvePropertyShape: id => parser.parsePropertyShapeIfPresent(id),
        }),
        findNodeShapeByTargetClass: targetClass => store.getSubjects(DataFactory.namedNode('http://www.w3.org/ns/shacl#targetClass'), targetClass, null)[0],
        findNodeShapesByTargetObjectsOf: predicate => store.getSubjects(DataFactory.namedNode('http://www.w3.org/ns/shacl#targetObjectsOf'), predicate, null)
            .filter(subject => store.countQuads(subject, DataFactory.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'), DataFactory.namedNode('http://www.w3.org/ns/shacl#NodeShape'), null) > 0),
        findNodeShapesByLogicalBranch: branch => {
            const nodeShapeType = DataFactory.namedNode('http://www.w3.org/ns/shacl#NodeShape')
            const rdfType = DataFactory.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type')
            const shNode = DataFactory.namedNode('http://www.w3.org/ns/shacl#node')
            const shapes = []
            if (store.countQuads(branch, rdfType, nodeShapeType, null) > 0) {
                shapes.push(branch)
            }
            for (const nodeTarget of store.getObjects(branch, shNode, null)) {
                if (store.countQuads(nodeTarget, rdfType, nodeShapeType, null) > 0) {
                    shapes.push(nodeTarget)
                }
            }
            return [...new Map(shapes.map(shape => [`${shape.termType}:${shape.value}`, shape])).values()]
        },
        findCompatibleNodeShapes: baseShape => {
            const base = resolveNodeShape(baseShape)
            if (!base) return []
            const baseClasses = base.targets.flatMap(target => target.kind === 'class' ? [target.class] : [])
            return store.getSubjects(DataFactory.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'), DataFactory.namedNode('http://www.w3.org/ns/shacl#NodeShape'), null)
                .filter(candidate => candidate.value !== baseShape.value)
                .filter(candidate => {
                    const candidateShape = resolveNodeShape(candidate)
                    const candidateClasses = candidateShape?.targets.flatMap(target => target.kind === 'class' ? [target.class] : []) || []
                    return candidateClasses.some(candidateClass =>
                        baseClasses.some(baseClass => isSubclassOf(store, candidateClass, baseClass))
                    )
                })
        },
        labelForTerm: term => {
            const label = store.getObjects(term, DataFactory.namedNode('http://www.w3.org/2000/01/rdf-schema#label'), null)[0]
            return label?.value
        },
    })

    return {
        compile: iri => compiler.compileNodeShape(resolveNodeShape(DataFactory.namedNode(iri))!),
    }
}

function isSubclassOf(store: Store, candidateClass: any, baseClass: any, visited = new Set<string>()): boolean {
    if (candidateClass.equals(baseClass)) {
        return true
    }
    if (visited.has(candidateClass.value)) {
        return false
    }
    visited.add(candidateClass.value)

    return store.getObjects(candidateClass, DataFactory.namedNode('http://www.w3.org/2000/01/rdf-schema#subClassOf'), null)
        .some(parent => parent.termType === 'NamedNode' && isSubclassOf(store, parent, baseClass, visited))
}

describe('FormShapeCompiler', () => {
    it('projects datatype, cardinality and value constraints into form properties', () => {
        const store = storeFromTurtle(`
            ex:BookShape a sh:NodeShape ;
                sh:property [
                    sh:path ex:title ;
                    sh:name "Title" ;
                    sh:description "Shown title" ;
                    sh:datatype xsd:string ;
                    sh:minCount 1 ;
                    sh:maxCount 2 ;
                    sh:minLength 3 ;
                    sh:pattern ".+" ;
                    sh:in ( "A" "B" )
                ] .
        `)

        const shape = compilerFor(store).compile(`${EX}BookShape`)
        const property = shape.properties[0]

        expect(property.label).toBe('Title')
        expect(property.description?.value).toBe('Shown title')
        expect(property.datatype?.value).toBe('http://www.w3.org/2001/XMLSchema#string')
        expect(property.minCount).toBe(1)
        expect(property.maxCount).toBe(2)
        expect(property.minLength).toBe(3)
        expect(property.pattern).toBe('.+')
        expect(property.shaclIn?.map(term => term.value)).toEqual(['A', 'B'])
        expect(shape.properties.length).toBeGreaterThan(0)
    })

    it('resolves labels and descriptions at the form compilation boundary', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                skos:prefLabel "Fallback label" ;
                rdfs:comment "Readable description" ;
                sh:property [
                    sh:path ex:value ;
                    rdfs:label "Value label"
                ] .
        `)

        const shape = compilerFor(store).compile(`${EX}Shape`)

        expect(shape.label).toBe('Fallback label')
        expect(shape.description).toBe('Readable description')
        expect(shape.properties[0].label).toBe('Value label')
    })

    it('preserves sh:message as validation-message metadata, not description text', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:name "Shape label" ;
                sh:description "Shape help" ;
                sh:message "Shape validation message" ;
                sh:property [
                    sh:path ex:value ;
                    rdfs:comment "Property help" ;
                    sh:message "Property validation message"
                ] .
        `)

        const shape = compilerFor(store).compile(`${EX}Shape`)

        expect(shape.description).toBe('Shape help')
        expect(shape.messages.map(message => message.value)).toEqual(['Shape validation message'])
        expect(shape.properties[0].description?.value).toBe('Property help')
        expect(shape.properties[0].messages.map(message => message.value)).toEqual(['Property validation message'])
    })

    it('keeps nested sh:node definitions as form-shape references', () => {
        const store = storeFromTurtle(`
            ex:ParentShape a sh:NodeShape ;
                sh:property [
                    sh:path ex:child ;
                    sh:name "Child" ;
                    sh:node ex:ChildShape
                ] .

            ex:ChildShape a sh:NodeShape ;
                sh:property [ sh:path ex:name ; sh:name "Name" ] .
        `)

        const shape = compilerFor(store).compile(`${EX}ParentShape`)

        expect(shape.properties[0].nodeShape?.value).toBe(`${EX}ChildShape`)
        expect(shape.properties[0].nestedNodeShapes.map(term => term.value)).toEqual([`${EX}ChildShape`])
    })

    it('retains alternative paths and suppresses duplicate branch properties', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:property [
                    sh:path [ sh:alternativePath ( ex:email ex:mbox ) ] ;
                    sh:name "Contact"
                ] ;
                sh:property [
                    sh:path ex:email ;
                    sh:name "Email"
                ] ;
                sh:property [
                    sh:path ex:mbox ;
                    sh:name "Mailbox"
                ] ;
                sh:property [
                    sh:path ex:name ;
                    sh:name "Name"
                ] .
        `)

        const shape = compilerFor(store).compile(`${EX}Shape`)

        expect(shape.properties.map(property => property.label)).toEqual(['Contact', 'Name'])
        expect(shape.properties[0].path?.kind).toBe('alternative')
        expect(shape.properties[0].pathAlternatives?.map(path => path.value)).toEqual([`${EX}email`, `${EX}mbox`])
        expect(shape.properties[0].pathAlternativeLabels).toEqual({
            [`${EX}email`]: 'Email',
            [`${EX}mbox`]: 'Mailbox',
        })
    })

    it('keeps under-specified alternative paths visible without projecting unsafe branch templates', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:property [
                    sh:path [ sh:alternativePath ( ex:first ex:derived ex:missing ) ] ;
                    sh:name "Choice"
                ] ;
                sh:property [
                    sh:path ex:first ;
                    sh:name "First" ;
                    sh:datatype xsd:string
                ] .

            ex:DerivedShape a sh:NodeShape ;
                sh:targetObjectsOf ex:derived ;
                sh:property [
                    sh:path ex:nested ;
                    sh:name "Nested"
                ] .
        `)

        const shape = compilerFor(store).compile(`${EX}Shape`)
        const property = shape.properties[0]

        expect(property.pathAlternatives?.map(path => path.value)).toEqual([
            `${EX}first`,
            `${EX}derived`,
            `${EX}missing`,
        ])
        expect(property.pathAlternativeLabels[`${EX}missing`]).toBe('missing')
        expect(property.pathAlternativeBranches[`${EX}first`]?.label).toBe('First')
        expect(property.pathAlternativeBranches[`${EX}derived`]?.nestedNodeShapes.map(shape => shape.value)).toEqual([`${EX}DerivedShape`])
        expect(property.pathAlternativeBranches[`${EX}missing`]).toBeUndefined()
    })

    it('projects node-valued alternative branches with anonymous sh:or node wrappers', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:property [
                    sh:path [ sh:alternativePath ( ex:literal ex:nodeValue ex:missing ) ] ;
                    sh:name "Choice"
                ] ;
                sh:property [
                    sh:path ex:literal ;
                    sh:name "Literal" ;
                    sh:datatype xsd:string
                ] ;
                sh:property [
                    sh:path ex:nodeValue ;
                    sh:name "Node value" ;
                    sh:or (
                        [ sh:node ex:ShapeA ]
                        [ sh:node ex:ShapeB ]
                    )
                ] .

            ex:ShapeA a sh:NodeShape ;
                sh:targetClass ex:ClassA ;
                sh:property [ sh:path ex:a ; sh:name "A" ] .

            ex:ShapeB a sh:NodeShape ;
                sh:targetClass ex:ClassB ;
                sh:property [ sh:path ex:b ; sh:name "B" ] .
        `)

        const shape = compilerFor(store).compile(`${EX}Shape`)
        const property = shape.properties[0]
        const nodeBranch = property.pathAlternativeBranches[`${EX}nodeValue`]

        expect(property.pathAlternativeBranches[`${EX}literal`]?.label).toBe('Literal')
        expect(nodeBranch?.logicalAlternatives[0].shapes).toHaveLength(2)
        expect(nodeBranch?.valueNodeShapes.map(shape => shape.value)).toEqual([`${EX}ShapeA`, `${EX}ShapeB`])
        expect(property.pathAlternativeBranches[`${EX}missing`]).toBeUndefined()
    })

    it('includes effective properties from sh:and composition', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:and ( ex:ComposedShape ) ;
                sh:property [ sh:path ex:own ; sh:name "Own" ] .

            ex:ComposedShape a sh:NodeShape ;
                sh:property [ sh:path ex:composed ; sh:name "Composed" ] .
        `)

        const shape = compilerFor(store).compile(`${EX}Shape`)

        expect(shape.properties.map(property => property.label)).toEqual(['Own', 'Composed'])
        expect(shape.composedNodeShapes.map(term => term.value)).toEqual([`${EX}ComposedShape`])
        expect(shape.properties.length).toBeGreaterThan(0)
    })

    it('includes effective properties from every node-level sh:node value', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:node ex:FirstShape, ex:SecondShape ;
                sh:property [ sh:path ex:own ; sh:name "Own" ] .

            ex:FirstShape a sh:NodeShape ;
                sh:property [ sh:path ex:first ; sh:name "First" ] .

            ex:SecondShape a sh:NodeShape ;
                sh:property [ sh:path ex:second ; sh:name "Second" ] .
        `)

        const shape = compilerFor(store).compile(`${EX}Shape`)

        expect(shape.properties.map(property => property.label).sort()).toEqual(['First', 'Own', 'Second'])
        expect(shape.composedNodeShapes.map(term => term.value).sort()).toEqual([`${EX}FirstShape`, `${EX}SecondShape`])
    })

    it('applies every property-level sh:node value', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:property [
                    sh:path ex:value ;
                    sh:node ex:StructuralA, ex:StructuralB, ex:ValueOnly ;
                ] .

            ex:StructuralA a sh:NodeShape ; sh:property [ sh:path ex:a ] .
            ex:StructuralB a sh:NodeShape ; sh:property [ sh:path ex:b ] .
            ex:ValueOnly a sh:NodeShape ; sh:nodeKind sh:IRI .
        `)

        const property = compilerFor(store).compile(`${EX}Shape`).properties[0]

        expect(property.nodeShapes.map(term => term.value).sort()).toEqual([`${EX}StructuralA`, `${EX}StructuralB`, `${EX}ValueOnly`])
        expect(property.nestedNodeShapes.map(term => term.value).sort()).toEqual([`${EX}StructuralA`, `${EX}StructuralB`])
        expect(property.nodeKind?.value).toBe('http://www.w3.org/ns/shacl#IRI')
    })

    it('keeps every sh:or and sh:xone constraint of a shape', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:or ( [ sh:property [ sh:path ex:a ] ] [ sh:property [ sh:path ex:b ] ] ) ;
                sh:xone ( [ sh:property [ sh:path ex:c ] ] [ sh:property [ sh:path ex:d ] ] ) ;
                sh:property [
                    sh:path ex:value ;
                    sh:or ( [ sh:datatype xsd:string ] [ sh:datatype xsd:integer ] ) ;
                    sh:or ( [ sh:minLength 1 ] [ sh:maxLength 5 ] ) ;
                    sh:xone ( [ sh:pattern "a" ] [ sh:pattern "b" ] ) ;
                ] .
        `)

        const shape = compilerFor(store).compile(`${EX}Shape`)

        expect(shape.logicalAlternatives.map(alternative => alternative.kind).sort()).toEqual(['or', 'xone'])
        expect(shape.properties[0].logicalAlternatives.map(alternative => alternative.kind).sort()).toEqual(['or', 'or', 'xone'])
        expect(shape.properties[0].logicalAlternatives.every(alternative => alternative.shapes.length === 2)).toBe(true)
    })

    it('includes anonymous sh:and property-shape members', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:and (
                    ex:BaseShape
                    [
                        sh:path ex:extra ;
                        sh:name "Extra"
                    ]
                ) .

            ex:BaseShape a sh:NodeShape ;
                sh:property [
                    sh:path ex:base ;
                    sh:name "Base"
                ] .
        `)

        const shape = compilerFor(store).compile(`${EX}Shape`)

        expect(shape.properties.map(property => property.label)).toEqual(['Base', 'Extra'])
        const extraSources = shape.properties.find(property => property.label === 'Extra')?.sourceShapes || []
        expect(extraSources).toHaveLength(2)
        expect(extraSources[1].termType).toBe('BlankNode')
        expect(shape.properties.length).toBeGreaterThan(0)
    })

    it('projects focus-node value constraints without assigning a form role', () => {
        const store = storeFromTurtle(`
            ex:ValueShape a sh:NodeShape ;
                sh:datatype xsd:string ;
                sh:nodeKind sh:Literal ;
                sh:pattern "^[a-z]+$" ;
                sh:targetObjectsOf ex:value .
        `)

        const shape = compilerFor(store).compile(`${EX}ValueShape`)

        expect(shape.properties).toEqual([])
        expect(shape.valueConstraints.datatype?.value).toBe('http://www.w3.org/2001/XMLSchema#string')
        expect(shape.valueConstraints.nodeKind?.value).toBe('http://www.w3.org/ns/shacl#Literal')
        expect(shape.valueConstraints.pattern).toBe('^[a-z]+$')
    })

    it('uses value-only sh:node shapes as property value constraints, not nested empty forms', () => {
        const store = storeFromTurtle(`
            ex:ParentShape a sh:NodeShape ;
                sh:property [
                    sh:path ex:child ;
                    sh:name "Child" ;
                    sh:node ex:ChildValueShape
                ] .

            ex:ChildValueShape a sh:NodeShape ;
                sh:datatype xsd:string ;
                sh:nodeKind sh:Literal .
        `)

        const shape = compilerFor(store).compile(`${EX}ParentShape`)
        const property = shape.properties[0]

        expect(property.nodeShape?.value).toBe(`${EX}ChildValueShape`)
        expect(property.nestedNodeShapes).toEqual([])
        expect(property.datatype?.value).toBe('http://www.w3.org/2001/XMLSchema#string')
        expect(property.nodeKind?.value).toBe('http://www.w3.org/ns/shacl#Literal')
    })

    it('derives structural value-node shapes from sh:targetObjectsOf', () => {
        const store = storeFromTurtle(`
            ex:ParentShape a sh:NodeShape ;
                sh:property [
                    sh:path ex:child ;
                    sh:name "Child" ;
                    sh:nodeKind sh:BlankNodeOrIRI
                ] .

            ex:ChildShape a sh:NodeShape ;
                sh:targetObjectsOf ex:child ;
                sh:property [
                    sh:path ex:name ;
                    sh:name "Name"
                ] .
        `)

        const shape = compilerFor(store).compile(`${EX}ParentShape`)
        const property = shape.properties[0]

        expect(property.nestedNodeShapes.map(shape => shape.value)).toEqual([`${EX}ChildShape`])
        expect(property.nodeKind?.value).toBe('http://www.w3.org/ns/shacl#BlankNodeOrIRI')
    })

    it('derives value-only value-node constraints from sh:targetObjectsOf', () => {
        const store = storeFromTurtle(`
            ex:ParentShape a sh:NodeShape ;
                sh:property [
                    sh:path ex:code ;
                    sh:name "Code"
                ] .

            ex:CodeShape a sh:NodeShape ;
                sh:targetObjectsOf ex:code ;
                sh:datatype xsd:string ;
                sh:nodeKind sh:Literal ;
                sh:pattern "^[A-Z]+$" .
        `)

        const shape = compilerFor(store).compile(`${EX}ParentShape`)
        const property = shape.properties[0]

        expect(property.nestedNodeShapes).toEqual([])
        expect(property.datatype?.value).toBe('http://www.w3.org/2001/XMLSchema#string')
        expect(property.nodeKind?.value).toBe('http://www.w3.org/ns/shacl#Literal')
        expect(property.pattern).toBe('^[A-Z]+$')
    })

    it('does not treat logical alternatives as unconditional effective properties', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:or (
                    [
                        sh:property [
                            sh:path ex:email ;
                            sh:name "Email"
                        ]
                    ]
                    [
                        sh:property [
                            sh:path ex:phone ;
                            sh:name "Phone"
                        ]
                    ]
                ) ;
                sh:xone ( ex:A ex:B ) .
        `)

        const shape = compilerFor(store).compile(`${EX}Shape`)

        expect(shape.properties).toEqual([])
        expect(shape.logicalAlternatives.map(alternative => alternative.kind)).toEqual(['or', 'xone'])
        expect(shape.valueConstraints).toEqual({})
    })

    it('handles cyclic sh:and composition without recursing indefinitely', () => {
        const store = storeFromTurtle(`
            ex:A a sh:NodeShape ;
                sh:property [ sh:path ex:a ; sh:name "A property" ] ;
                sh:and ( ex:B ) .

            ex:B a sh:NodeShape ;
                sh:property [ sh:path ex:b ; sh:name "B property" ] ;
                sh:and ( ex:A ) .
        `)

        const shape = compilerFor(store).compile(`${EX}A`)

        expect(shape.properties.map(property => property.label)).toEqual(['A property', 'B property'])
    })

    it('finds compatible concrete node-shape choices through rdfs:subClassOf', () => {
        const store = storeFromTurtle(`
            ex:ConcreteClass rdfs:subClassOf ex:BaseClass .

            ex:ContainerShape a sh:NodeShape ;
                sh:property [
                    sh:path ex:value ;
                    sh:name "Value" ;
                    sh:node ex:BaseShape
                ] .

            ex:BaseShape a sh:NodeShape ;
                sh:targetClass ex:BaseClass ;
                sh:property [ sh:path ex:base ; sh:name "Base" ] .

            ex:ConcreteShape a sh:NodeShape ;
                sh:targetClass ex:ConcreteClass ;
                sh:property [ sh:path ex:source ; sh:name "Source" ] .
        `)

        const shape = compilerFor(store).compile(`${EX}ContainerShape`)

        expect(shape.properties[0].compatibleNodeShapes.map(term => term.value)).toEqual([`${EX}ConcreteShape`])
    })

    it('compiles RML PredicateObjectMap effective properties from all sh:and branches', () => {
        const store = rmlStore()

        const shape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLPredicateObjectMapShape')
        const labels = shape.properties.map(property => property.label)

        expect(labels).toContain('graph/graphMap')
        expect(labels).toContain('logicalTarget')
        expect(labels).toContain('predicate/predicateMap')
        expect(labels).toContain('object/objectMap/quotedTriplesMap')
    })

    it('derives RML PredicateObjectMap as the value shape of TriplesMap predicateObjectMap', () => {
        const store = rmlStore()

        const shape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLTriplesMapShape')
        const property = shape.properties.find(property => property.writablePath?.value === `${RML}predicateObjectMap`)

        expect(property?.nestedNodeShapes.map(shape => shape.value)).toContain('http://w3id.org/rml/shapes/RMLPredicateObjectMapShape')
        expect(property?.nodeKind?.value).toBe('http://www.w3.org/ns/shacl#BlankNodeOrIRI')
    })

    it('preserves RML objectMap branch-local logical value-shape choices', () => {
        const store = rmlStore()

        const shape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLPredicateObjectMapShape')
        const property = shape.properties.find(property => property.label === 'object/objectMap/quotedTriplesMap')
        const objectMapBranch = property?.pathAlternativeBranches[`${RML}objectMap`]

        expect(objectMapBranch?.logicalAlternatives[0].kind).toBe('or')
        expect(objectMapBranch?.logicalAlternatives[0].shapes).toHaveLength(3)
    })

    it('compiles RML RefObjectMap sh:and members as same-focus properties', () => {
        const store = rmlStore()

        const shape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLRefObjectMapShape')
        const joinCondition = shape.properties.find(property => property.label === 'joinCondition')
        const parentTriplesMap = shape.properties.find(property => property.label === 'parentTriplesMap')

        expect(shape.properties.map(property => property.label)).toEqual(['joinCondition', 'parentTriplesMap'])
        expect(joinCondition?.writablePath?.value).toBe(`${RML}joinCondition`)
        expect(parentTriplesMap?.writablePath?.value).toBe(`${RML}parentTriplesMap`)
        expect(shape.composedNodeShapes).toEqual([])
    })

    it('compiles RML ChildMap effective properties even without direct sh:property', () => {
        const store = rmlStore()

        const shape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLChildMapShape')
        const labels = shape.properties.map(property => property.label)

        expect(labels).toContain('template/constant/reference/functionExecution')
        expect(shape.properties.length).toBeGreaterThan(0)
    })

    it('uses the RML logical-source shape explicitly referenced by sh:node', () => {
        const store = rmlStore()

        const shape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLTriplesMapPropertiesShape')
        const logicalSource = shape.properties.find(property => property.label === 'logicalSource')

        expect(logicalSource?.nodeShape?.value).toBe('http://w3id.org/rml/shapes/RMLLogicalSourceShape')
        expect(logicalSource?.nestedNodeShapes.map(shape => shape.value)).toEqual(['http://w3id.org/rml/shapes/RMLLogicalSourceShape'])
        expect(logicalSource?.compatibleNodeShapes).toEqual([])
    })

    it('includes same-focus properties from node-level sh:node composition in RML LogicalSource', () => {
        const store = rmlStore()

        const shape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLLogicalSourceShape')
        const labels = shape.properties.map(property => property.label)

        expect(labels).toContain('rml:source')
        expect(labels).toContain('rml:referenceFormulation')
        expect(labels).toContain('rml:iterator')
        expect(shape.composedNodeShapes.map(term => term.value)).toEqual(expect.arrayContaining([
            'http://w3id.org/rml/shapes/RMLAbstractLogicalSourceShape',
            'http://w3id.org/rml/shapes/RMLIterableShape',
        ]))
    })

    it('projects direct RML Join alternative branches as branch-specific templates', () => {
        const store = rmlStore()

        const shape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLJoinShape')
        const parentAlternative = shape.properties.find(property => property.label === 'parentMap/parent')

        expect(parentAlternative?.pathAlternativeLabels[`${RML}parent`]).toBe('parent')
        expect(parentAlternative?.pathAlternativeLabels[`${RML}parentMap`]).toBe('parentMap')
        expect(parentAlternative?.pathAlternativeBranches[`${RML}parent`]?.label).toBe('parent')
        expect(parentAlternative?.pathAlternativeBranches[`${RML}parentMap`]?.label).toBe('parentMap')
    })

    it('projects composed RML ChildMap alternative branches as branch-specific templates', () => {
        const store = rmlStore()

        const shape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLChildMapShape')
        const expressionAlternative = shape.properties.find(property => property.label === 'template/constant/reference/functionExecution')

        expect(expressionAlternative?.pathAlternativeLabels[`${RML}template`]).toBe('template')
        expect(expressionAlternative?.pathAlternativeLabels[`${RML}reference`]).toBe('reference')
        expect(expressionAlternative?.pathAlternativeBranches[`${RML}template`]?.label).toBe('template')
        expect(expressionAlternative?.pathAlternativeBranches[`${RML}reference`]?.label).toBe('reference')
    })

    it('projects composed RML TriplesMap alternative branches as branch-specific templates', () => {
        const store = rmlStore()

        const shape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLTriplesMapShape')
        const subjectAlternative = shape.properties.find(property => property.label === 'subjectMap/subject/quotedTriplesMap')

        expect(subjectAlternative?.pathAlternativeLabels[`${RML}subject`]).toBe('subject')
        expect(subjectAlternative?.pathAlternativeLabels[`${RML}subjectMap`]).toBe('subjectMap')
        expect(subjectAlternative?.pathAlternativeBranches[`${RML}subject`]?.label).toBe('subject')
        expect(subjectAlternative?.pathAlternativeBranches[`${RML}subjectMap`]?.label).toBe('subjectMap')
        expect(subjectAlternative?.pathAlternativeBranches[`${RML}subjectMap`]?.logicalAlternatives.map(alternative => alternative.kind)).toEqual(['or'])
    })

    it('represents RML value-only NodeShapes as focus-node value constraints', () => {
        const store = rmlStore()

        const childShape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLchildShape')
        const strategyAppendShape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLStrategyAppendShape')

        expect(childShape.properties).toEqual([])
        expect(childShape.valueConstraints.nodeKind?.value).toBe('http://www.w3.org/ns/shacl#Literal')
        expect(strategyAppendShape.properties).toEqual([])
        expect(strategyAppendShape.valueConstraints.shaclIn?.map(term => term.value)).toContain(`${RML}append`)
    })

    it('includes RML-IO source shapes required by the combined demo fixture', () => {
        const store = rmlStore()

        const sourceShape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLSourceShape')
        const relativePathSourceShape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLRelativePathSourceShape')
        const logicalSourceShape = compilerFor(store).compile('http://w3id.org/rml/shapes/RMLLogicalSourceShape')
        const sourceProperty = logicalSourceShape.properties.find(property => property.label === 'rml:source')

        expect(sourceShape.properties.map(property => property.label)).toEqual(expect.arrayContaining([
            'rml:null',
            'rml:compression',
            'rml:encoding',
        ]))
        expect(relativePathSourceShape.properties.map(property => property.label)).toEqual(expect.arrayContaining([
            'rml:root',
            'rml:path',
        ]))
        expect(sourceProperty?.nodeShape?.value).toBe('http://w3id.org/rml/shapes/RMLSourceShape')
        expect(sourceProperty?.nestedNodeShapes.map(term => term.value)).toContain('http://w3id.org/rml/shapes/RMLSourceShape')
        expect(sourceProperty?.compatibleNodeShapes.map(term => term.value)).not.toContain('http://w3id.org/rml/shapes/RMLRelativePathSourceShape')
    })

    it('keeps logical alternatives explicit', () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:or ( ex:EmailShape ex:PhoneShape ) ;
                sh:property [
                    sh:path ex:contact ;
                    sh:name "Contact" ;
                    sh:xone ( ex:EmailValueShape ex:PhoneValueShape )
                ] .

            ex:EmailShape a sh:NodeShape .
            ex:PhoneShape a sh:NodeShape .
        `)

        const shape = compilerFor(store).compile(`${EX}Shape`)

        expect(shape.logicalAlternatives).toEqual([{
            kind: 'or',
            shapes: [DataFactory.namedNode(`${EX}EmailShape`), DataFactory.namedNode(`${EX}PhoneShape`)],
        }])
        expect(shape.properties[0].logicalAlternatives).toEqual([{
            kind: 'xone',
            shapes: [DataFactory.namedNode(`${EX}EmailValueShape`), DataFactory.namedNode(`${EX}PhoneValueShape`)],
        }])
    })

    it('preserves sh:message in the final SHACL validation report', async () => {
        const store = storeFromTurtle(`
            ex:Shape a sh:NodeShape ;
                sh:targetNode ex:Focus ;
                sh:property [
                    sh:path ex:required ;
                    sh:minCount 1 ;
                    sh:message "Required value is missing"
                ] .
        `)

        const report = await new Validator(store, { details: true, factory: DataFactory }).validate({ dataset: store })
        const messages = JSON.stringify(report)

        expect(report.conforms).toBe(false)
        expect(messages).toContain('Required value is missing')
    })
})

describe('documentation metadata and target nodes', () => {
    const store = storeFromTurtle(`
        ex:PersonShape a sh:NodeShape ;
            sh:targetClass ex:Person ;
            sh:targetNode ex:alice, ex:bob ;
            rdfs:seeAlso <http://example.org/doc/person> ;
            rdfs:isDefinedBy <http://example.org/vocab> ;
            sh:property [
                sh:path ex:name ;
                sh:datatype xsd:string ;
                rdfs:seeAlso <http://example.org/doc/name>, "https://example.org/other" ;
                rdfs:isDefinedBy <http://example.org/vocab> ;
            ] , [
                sh:path ex:age ;
                sh:datatype xsd:integer ;
            ] .
    `)

    it('keeps rdfs:seeAlso and rdfs:isDefinedBy of a node shape', () => {
        const shape = compilerFor(store).compile(`${EX}PersonShape`)
        expect(shape.seeAlso.map(term => term.value)).toEqual(['http://example.org/doc/person'])
        expect(shape.isDefinedBy.map(term => term.value)).toEqual(['http://example.org/vocab'])
    })

    it('keeps rdfs:seeAlso and rdfs:isDefinedBy of a property shape, and leaves them empty otherwise', () => {
        const properties = compilerFor(store).compile(`${EX}PersonShape`).properties
        const name = properties.find(property => property.writablePath?.value === `${EX}name`)!
        const age = properties.find(property => property.writablePath?.value === `${EX}age`)!
        expect(name.seeAlso.map(term => term.value).sort()).toEqual(['http://example.org/doc/name', 'https://example.org/other'])
        expect(name.isDefinedBy.map(term => term.value)).toEqual(['http://example.org/vocab'])
        expect(age.seeAlso).toEqual([])
        expect(age.isDefinedBy).toEqual([])
    })

    it('exposes the sh:targetNode values of a node shape', () => {
        const shape = compilerFor(store).compile(`${EX}PersonShape`)
        expect(shape.targetNodes.map(term => term.value).sort()).toEqual([`${EX}alice`, `${EX}bob`])
        expect(shape.targetClasses.map(term => term.value)).toEqual([`${EX}Person`])
    })
})
