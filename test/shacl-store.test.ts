import { describe, expect, it } from 'vitest'
import { DataFactory, Parser, Term } from 'n3'
import { ShaclShapeValidator, SHACLStore } from '../src/shacl'

/**
 * Characterisation of the queries, the RDF-list handling and the shapes-graph
 * validation that `SHACLStore` offers. Everything goes through the helpers at
 * the top, so the tests keep their meaning when the classes behind them are
 * folded into one store.
 */

const EX = 'http://example.org/'
const SH = 'http://www.w3.org/ns/shacl#'
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'

const ex = (name: string) => DataFactory.namedNode(`${EX}${name}`)

function parseTurtle(turtle: string) {
    const prelude = `
        @prefix ex: <${EX}> .
        @prefix sh: <${SH}> .
        @prefix rdf: <${RDF}> .
        @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
        @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
    `
    return new Parser().parse(`${prelude}\n${turtle}`)
}

function shapes(turtle: string, languages = ['en']) {
    const store = new SHACLStore(parseTurtle(turtle))
    return {
        store,
        registry: store,
        label: (subject: Term) => store.getLabel(subject, languages),
    }
}

describe('SHACL store: RDF lists', () => {
    it('reads a well-formed list', () => {
        const { store, registry } = shapes(`ex:Prop sh:in ( ex:a ex:b ex:c ) .`)
        const head = store.getObjects(ex('Prop'), `${SH}in`, null)[0]

        expect(registry.getList(head).map(term => term.value)).toEqual([`${EX}a`, `${EX}b`, `${EX}c`])
    })

    it('accepts list nodes that are also typed rdf:List', () => {
        // The n3 implementation rejects rdf:type triples on list nodes (rdfjs/N3.js#546).
        const { store, registry } = shapes(`
            ex:Prop sh:in _:l1 .
            _:l1 a rdf:List ; rdf:first ex:a ; rdf:rest _:l2 .
            _:l2 a rdf:List ; rdf:first ex:b ; rdf:rest rdf:nil .
        `)
        const head = store.getObjects(ex('Prop'), `${SH}in`, null)[0]

        expect(registry.getList(head).map(term => term.value)).toEqual([`${EX}a`, `${EX}b`])
    })

    it('ignores a malformed list without failing', () => {
        const { store, registry } = shapes(`
            ex:Prop sh:in _:m .
            _:m rdf:first ex:a , ex:b ; rdf:rest rdf:nil .
        `)
        const head = store.getObjects(ex('Prop'), `${SH}in`, null)[0]

        expect(registry.getList(head)).toEqual([])
    })

    it('returns an empty list for a term that is not a list head', () => {
        const { registry } = shapes(`ex:Prop sh:name "x" .`)

        expect(registry.getList(ex('Prop'))).toEqual([])
    })
})

describe('SHACL store: labels', () => {
    const labelled = (languages: string[]) => shapes(`
        ex:S sh:name "Titre"@fr , "Title"@en , "Plain" .
        ex:T rdfs:label "Only a label" .
        ex:U sh:name "Name wins" ; rdfs:label "Label loses" .
    `, languages)

    it('prefers the first requested language', () => {
        expect(labelled(['en']).label(ex('S'))).toBe('Title')
        expect(labelled(['fr', 'en']).label(ex('S'))).toBe('Titre')
    })

    it('falls back to the untagged literal when "" is among the languages', () => {
        expect(labelled(['de', '']).label(ex('S'))).toBe('Plain')
    })

    it('uses rdfs:label when there is no sh:name, and sh:name first otherwise', () => {
        const { label } = labelled(['en', ''])

        expect(label(ex('T'))).toBe('Only a label')
        expect(label(ex('U'))).toBe('Name wins')
    })

    it('returns an empty string for a subject without a label', () => {
        expect(labelled(['en']).label(ex('Nothing'))).toBe('')
    })
})

describe('SHACL store: shape discovery', () => {
    it('lists property shapes and the group of a property shape', () => {
        const { registry } = shapes(`
            ex:Shape a sh:NodeShape ; sh:property ex:P1 , ex:P2 .
            ex:P1 sh:path ex:one ; sh:group ex:Main .
            ex:P2 sh:path ex:two .
        `)

        expect(registry.getPropertyShapes(ex('Shape')).map(term => term.value)).toEqual([`${EX}P1`, `${EX}P2`])
        expect(registry.getGroup(ex('P1'))?.value).toBe(`${EX}Main`)
        expect(registry.getGroup(ex('P2'))).toBeUndefined()
    })

    it('lists the sh:PropertyGroup subjects by identifier', () => {
        const { registry } = shapes(`
            ex:Main a sh:PropertyGroup .
            ex:Side a sh:PropertyGroup .
            ex:NotAGroup a sh:NodeShape .
        `)

        expect([...registry.propertyGroupIds].sort()).toEqual([`${EX}Main`, `${EX}Side`])
    })

    it('finds the outer shape when another shape targeting the class is composed by it', () => {
        const { registry } = shapes(`
            ex:Properties a sh:NodeShape ; sh:targetClass ex:Book ; sh:property [ sh:path ex:title ] .
            ex:Complete a sh:NodeShape ; sh:targetClass ex:Book ; sh:and ( ex:Properties ) .
        `)

        expect(registry.findNodeShapeByTargetClass(ex('Book'))?.value).toBe(`${EX}Complete`)
    })

    it('finds node shapes by sh:targetObjectsOf and ignores property shapes', () => {
        const { registry } = shapes(`
            ex:ValueShape a sh:NodeShape ; sh:targetObjectsOf ex:child .
            ex:Prop a sh:PropertyShape ; sh:path ex:x ; sh:targetObjectsOf ex:child .
        `)

        expect(registry.findNodeShapesByTargetObjectsOf(ex('child')).map(term => term.value)).toEqual([`${EX}ValueShape`])
    })

    it('finds the node shapes of a logical branch, directly and through sh:node', () => {
        // An untyped branch that has triples is itself a node shape (SHACL allows implicit
        // shapes), so a wrapper `[ sh:node ex:Wrapped ]` yields the wrapper and the wrapped shape.
        const { registry } = shapes(`
            ex:Direct a sh:NodeShape .
            ex:Wrapped a sh:NodeShape .
            ex:Wrapper sh:node ex:Wrapped .
        `)

        expect(registry.findNodeShapesByLogicalBranch(ex('Direct')).map(term => term.value)).toEqual([`${EX}Direct`])
        expect(registry.findNodeShapesByLogicalBranch(ex('Wrapper')).map(term => term.value)).toEqual([`${EX}Wrapper`, `${EX}Wrapped`])
        expect(registry.findNodeShapesByLogicalBranch(ex('NoTriples'))).toEqual([])
    })

    it('follows rdfs:subClassOf transitively and terminates on a cycle', () => {
        const { registry } = shapes(`
            ex:A rdfs:subClassOf ex:B .
            ex:B rdfs:subClassOf ex:C , ex:A .
        `)

        expect(registry.isSubclassOf(ex('A'), ex('A'))).toBe(true)
        expect(registry.isSubclassOf(ex('A'), ex('C'))).toBe(true)
        expect(registry.isSubclassOf(ex('C'), ex('A'))).toBe(false)
        expect(registry.isSubclassOf(ex('A'), ex('Unrelated'))).toBe(false)
    })

    it('parses a node shape on request and returns undefined for a term that is not a shape', () => {
        const { registry } = shapes(`
            ex:Shape a sh:NodeShape ; sh:property [ sh:path ex:p ] .
            ex:Plain ex:says "hello" .
        `)

        expect(registry.getNodeShape(ex('Shape'))?.propertyShapes).toHaveLength(1)
        expect(registry.getNodeShape(DataFactory.literal('x'))).toBeUndefined()
        expect(registry.getNodeShape(ex('Missing'))).toBeUndefined()
    })
})

describe('SHACL store: derived data follows the quads', () => {
    const list = (store: SHACLStore) => store.getObjects(ex('Prop'), `${SH}in`, null)[0]
    const withList = () => shapes(`ex:Prop sh:in ( ex:a ) .`).store

    it('rebuilds the list index after a quad is added', () => {
        const store = withList()
        expect(store.getList(list(store)).map(term => term.value)).toEqual([`${EX}a`])

        // append a second item: a -> b
        const [first] = store.getQuads(null, `${RDF}first`, null, null)
        const rest = store.getQuads(first.subject, `${RDF}rest`, null, null)[0]
        const second = DataFactory.blankNode('second')
        store.removeQuad(rest)
        store.addQuad(DataFactory.quad(first.subject, DataFactory.namedNode(`${RDF}rest`), second))
        store.addQuad(DataFactory.quad(second, DataFactory.namedNode(`${RDF}first`), ex('b')))
        store.addQuad(DataFactory.quad(second, DataFactory.namedNode(`${RDF}rest`), DataFactory.namedNode(`${RDF}nil`)))

        expect(store.getList(list(store)).map(term => term.value)).toEqual([`${EX}a`, `${EX}b`])
    })

    it('drops the list index when quads are removed, by any removal method', async () => {
        // removeMatches and deleteGraph remove through a stream: the quads go on a later tick.
        const removals: Array<(store: SHACLStore) => void> = [
            store => store.removeQuads(store.getQuads(null, `${RDF}first`, null, null)),
            store => store.removeMatches(null, `${RDF}first`, null, null),
            store => store.deleteGraph(DataFactory.defaultGraph()),
        ]
        for (const remove of removals) {
            const store = withList()
            const head = list(store)
            expect(store.getList(head)).toHaveLength(1)

            remove(store)
            await new Promise(resolve => setTimeout(resolve))

            expect(store.getList(head)).toEqual([])
        }
    })

    it('rebuilds the property group ids after a quad is added or removed', () => {
        const { store } = shapes(`ex:Main a sh:PropertyGroup .`)
        expect(store.propertyGroupIds).toEqual([`${EX}Main`])

        const side = DataFactory.quad(ex('Side'), DataFactory.namedNode(`${RDF}type`), DataFactory.namedNode(`${SH}PropertyGroup`))
        store.addQuad(side)
        expect([...store.propertyGroupIds].sort()).toEqual([`${EX}Main`, `${EX}Side`])

        store.removeQuad(side)
        expect(store.propertyGroupIds).toEqual([`${EX}Main`])
    })

    it('re-reads a parsed shape after a quad changes it', () => {
        const { store } = shapes(`ex:Shape a sh:NodeShape ; sh:property [ sh:path ex:one ] .`)
        expect(store.getNodeShape(ex('Shape'))?.propertyShapes).toHaveLength(1)

        store.addQuad(DataFactory.quad(ex('Shape'), DataFactory.namedNode(`${SH}property`), DataFactory.blankNode('two')))
        store.addQuad(DataFactory.quad(DataFactory.blankNode('two'), DataFactory.namedNode(`${SH}path`), ex('two')))

        expect(store.getNodeShape(ex('Shape'))?.propertyShapes).toHaveLength(2)
    })

    it('answers queries about quads added after the store was created', () => {
        const store = new SHACLStore()
        expect(store.getNodeShapeSubjects()).toEqual([])

        store.addQuads(parseTurtle(`ex:Late a sh:NodeShape .`))

        expect(store.getNodeShapeSubjects().map(term => term.value)).toEqual([`${EX}Late`])
    })

    it('is not a circular structure (a validation report that points to it can be serialised)', () => {
        const { store } = shapes(`ex:Shape a sh:NodeShape .`)

        expect(() => JSON.stringify({ dataset: store })).not.toThrow()
    })
})

describe('SHACL store: validation of the shapes graph', () => {
    it('accepts a well-formed shapes graph', async () => {
        const { store } = shapes(`
            ex:Shape a sh:NodeShape ;
                sh:targetClass ex:Book ;
                sh:property [ sh:path ex:title ; sh:minCount 1 ; sh:datatype xsd:string ] .
        `)

        const report = await new ShaclShapeValidator().validate(store)

        expect(report.conforms).toBe(true)
    })

    it('rejects a malformed constraint and formats the report', async () => {
        const { store } = shapes(`
            ex:Shape a sh:NodeShape ;
                sh:property [ sh:path ex:title ; sh:minCount "many" ] .
        `)
        const validator = new ShaclShapeValidator()

        const report = await validator.validate(store)

        expect(report.conforms).toBe(false)
        const text = validator.formatReport(report)
        expect(text.startsWith('- ')).toBe(true)
        expect(text).toContain('minCount')
    })

    it('says so when the report has no result details', () => {
        expect(new ShaclShapeValidator().formatReport({ results: [] })).toContain('no result details')
    })
})
