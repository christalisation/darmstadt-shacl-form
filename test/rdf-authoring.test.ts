import { describe, expect, it } from 'vitest'
import { DataFactory, Quad } from 'n3'
import { RDFAuthoring, ResourceDraft, ResourceId } from '../src/rdf'

const EX = 'http://example.org/'
const { namedNode, blankNode, literal, quad } = DataFactory
const iri = (local: string) => namedNode(EX + local)
const RDF_TYPE = namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type')

const PERSON = iri('PersonShape')
const ADDRESS = iri('AddressShape')

function draft(id: ResourceId, shape: ReturnType<typeof iri>, managed: string[], quads: Quad[], owner?: ResourceId): ResourceDraft {
    return { id, shape, owner, managedPredicates: managed.map(iri), quads }
}

function triples(engine: RDFAuthoring): string[] {
    return engine.store.getQuads(null, null, null, null)
        .map(q => `${q.subject.termType === 'BlankNode' ? '_:' : ''}${q.subject.value.replace(EX, '')} ${q.predicate.value.replace(EX, '').replace('http://www.w3.org/1999/02/22-rdf-syntax-ns#type', 'a')} ${q.object.termType === 'Literal' ? `"${q.object.value}"` : q.object.value.replace(EX, '')}`)
        .sort()
}

describe('RDFAuthoring identity', () => {
    it('allocates readable, unique IRIs under a namespace', () => {
        const engine = new RDFAuthoring()
        const first = engine.allocateId('Person Shape', { iri: true, namespace: EX })
        expect(first.value).toBe(`${EX}person-shape-1`)
        engine.loadExisting([quad(first, RDF_TYPE, iri('Person'))])
        expect(engine.allocateId('Person Shape', { iri: true, namespace: EX }).value).toBe(`${EX}person-shape-2`)
    })

    it('skips identifiers used as objects and identifiers the caller already holds', () => {
        const engine = new RDFAuthoring()
        engine.loadExisting([quad(iri('a'), iri('knows'), iri('person-1'))])
        const taken = iri('person-2')
        const id = engine.allocateId('person', { iri: true, namespace: EX, isTaken: candidate => candidate.equals(taken) })
        expect(id.value).toBe(`${EX}person-3`)
    })

    it('allocates blank nodes and does not confuse them with IRIs of the same text', () => {
        const engine = new RDFAuthoring()
        engine.loadExisting([quad(namedNode('person-1'), RDF_TYPE, iri('Person'))])
        const id = engine.allocateId('Person', { iri: false })
        expect(id.termType).toBe('BlankNode')
        expect(id.value).toBe('person-1')
    })

    it('uses a fallback base for labels without letters', () => {
        expect(RDFAuthoring.slug('???')).toBe('node')
        expect(RDFAuthoring.slug('http://w3id.org/rml/shapes/RMLTriplesMapShape')).toBe('rmltriplesmapshape')
    })
})

describe('RDFAuthoring save', () => {
    it('writes a root resource and its owned nested resource', () => {
        const engine = new RDFAuthoring()
        const person = iri('p1')
        const address = blankNode('a1')
        engine.save(person, [
            draft(person, PERSON, ['name', 'address', RDF_TYPE.value.replace(EX, '')], [
                quad(person, RDF_TYPE, iri('Person')),
                quad(person, iri('name'), literal('Alice')),
                quad(person, iri('address'), address),
            ]),
            draft(address, ADDRESS, ['city'], [quad(address, iri('city'), literal('Liege'))], person),
        ])

        expect(triples(engine)).toEqual(['_:a1 city "Liege"', 'p1 a Person', 'p1 address a1', 'p1 name "Alice"'])
        expect(engine.list({ root: true }).map(r => r.id.value)).toEqual([`${EX}p1`])
        expect(engine.get(address)).toMatchObject({ root: false, shape: ADDRESS })
        expect(engine.get(address)?.owner?.value).toBe(`${EX}p1`)
    })

    it('replaces only the managed predicates and keeps other data of the resource', () => {
        const engine = new RDFAuthoring()
        const person = iri('p1')
        engine.loadExisting([
            quad(person, iri('name'), literal('Old')),
            quad(person, iri('extra'), literal('not described by the shape')),
        ])
        engine.save(person, [draft(person, PERSON, ['name'], [quad(person, iri('name'), literal('New'))])])
        expect(triples(engine)).toEqual(['p1 extra "not described by the shape"', 'p1 name "New"'])
    })

    it('removes a nested resource that the edited draft no longer contains', () => {
        const engine = new RDFAuthoring()
        const person = iri('p1')
        const address = iri('a1')
        const withAddress = [
            draft(person, PERSON, ['address'], [quad(person, iri('address'), address)]),
            draft(address, ADDRESS, ['city'], [quad(address, iri('city'), literal('Liege'))], person),
        ]
        engine.save(person, withAddress)
        engine.save(person, [draft(person, PERSON, ['address'], [])])
        expect(triples(engine)).toEqual([])
        expect(engine.get(address)).toBeUndefined()
    })

    it('keeps a dropped nested resource that another resource still refers to, and releases it', () => {
        const engine = new RDFAuthoring()
        const person = iri('p1')
        const other = iri('p2')
        const address = iri('a1')
        engine.save(person, [
            draft(person, PERSON, ['address'], [quad(person, iri('address'), address)]),
            draft(address, ADDRESS, ['city'], [quad(address, iri('city'), literal('Liege'))], person),
        ])
        engine.save(other, [draft(other, PERSON, ['address'], [quad(other, iri('address'), address)])])

        engine.save(person, [draft(person, PERSON, ['address'], [])])

        expect(triples(engine)).toContain('a1 city "Liege"')
        expect(triples(engine)).toContain('p2 address a1')
        expect(engine.get(address)?.owner).toBeUndefined()
    })
})

describe('RDFAuthoring delete', () => {
    function build() {
        const engine = new RDFAuthoring()
        const person = iri('p1')
        const address = iri('a1')
        const org = iri('o1')
        const friend = iri('p2')
        engine.save(org, [draft(org, iri('OrgShape'), ['name'], [quad(org, iri('name'), literal('ACME'))])])
        engine.save(person, [
            draft(person, PERSON, ['address', 'worksFor'], [quad(person, iri('address'), address), quad(person, iri('worksFor'), org)]),
            draft(address, ADDRESS, ['city'], [quad(address, iri('city'), literal('Liege'))], person),
        ])
        engine.save(friend, [draft(friend, PERSON, ['knows'], [quad(friend, iri('knows'), person)])])
        return { engine, person, address, org, friend }
    }

    it('reports who refers to a resource without changing anything', () => {
        const { engine, person } = build()
        const before = triples(engine)
        expect(engine.referencesTo(person).map(q => q.subject.value)).toEqual([`${EX}p2`])
        expect(triples(engine)).toEqual(before)
    })

    it('removes the resource, its owned nested resource and the links pointing at it', () => {
        const { engine, person, address } = build()
        const result = engine.deleteResource(person)

        expect(result.removed.map(r => r.value)).toEqual([`${EX}p1`, `${EX}a1`])
        expect(result.unlinked.map(q => `${q.subject.value} ${q.predicate.value}`)).toEqual([`${EX}p2 ${EX}knows`])
        expect(engine.get(person)).toBeUndefined()
        expect(engine.get(address)).toBeUndefined()
        // the organisation referenced by the person is a separate resource and stays
        expect(triples(engine)).toEqual(['o1 name "ACME"'])
    })

    it('without cascade removes the node and the links to it, and releases what it owns', () => {
        const { engine, person, address } = build()
        const result = engine.deleteResource(person, { cascade: false })

        expect(result.removed.map(r => r.value)).toEqual([`${EX}p1`])
        expect(result.unlinked.map(q => `${q.subject.value} ${q.predicate.value}`)).toEqual([`${EX}p2 ${EX}knows`])
        expect(engine.get(person)).toBeUndefined()
        expect(engine.get(address)).toMatchObject({ owner: undefined })
        // the nested resource and the unrelated ones are untouched; nothing points at the deleted node
        expect(triples(engine)).toEqual(['a1 city "Liege"', 'o1 name "ACME"'])
        expect(engine.store.getQuads(null, null, person, null)).toEqual([])
    })

    it('lists the nested resources a cascading deletion would take along', () => {
        const { engine, person, address, org, friend } = build()
        expect(engine.dependentsOf(person).map(r => r.value)).toEqual([address.value])
        expect(engine.dependentsOf(org)).toEqual([])
        expect(engine.dependentsOf(friend)).toEqual([])
    })

    it('keeps an owned nested resource that something else refers to', () => {
        const { engine, person, address } = build()
        const other = iri('p3')
        engine.save(other, [draft(other, PERSON, ['address'], [quad(other, iri('address'), address)])])

        engine.deleteResource(person)

        expect(triples(engine)).toContain('a1 city "Liege"')
        expect(triples(engine)).toContain('p3 address a1')
        expect(engine.get(address)?.owner).toBeUndefined()
    })
})

describe('RDFAuthoring rename', () => {
    it('rewrites the identifier as subject and object and in the registry', () => {
        const engine = new RDFAuthoring()
        const person = iri('p1')
        const friend = iri('p2')
        engine.save(person, [draft(person, PERSON, ['name'], [quad(person, iri('name'), literal('Alice'))])])
        engine.save(friend, [draft(friend, PERSON, ['knows'], [quad(friend, iri('knows'), person)])])

        expect(engine.rename(person, iri('alice'))).toBe(true)

        expect(triples(engine)).toEqual(['alice name "Alice"', 'p2 knows alice'])
        expect(engine.get(iri('alice'))?.shape).toEqual(PERSON)
        expect(engine.get(person)).toBeUndefined()
    })

    it('refuses an identifier that is already in use', () => {
        const engine = new RDFAuthoring()
        engine.loadExisting([quad(iri('p1'), iri('name'), literal('A')), quad(iri('p2'), iri('name'), literal('B'))])
        expect(engine.rename(iri('p1'), iri('p2'))).toBe(false)
        expect(triples(engine)).toEqual(['p1 name "A"', 'p2 name "B"'])
    })
})

describe('RDFAuthoring reading', () => {
    it('lists resources by root flag, shape and class', () => {
        const engine = new RDFAuthoring()
        const person = iri('p1')
        const address = iri('a1')
        engine.save(person, [
            draft(person, PERSON, ['address', 'type'], [quad(person, RDF_TYPE, iri('Person')), quad(person, iri('address'), address)]),
            draft(address, ADDRESS, ['city'], [quad(address, iri('city'), literal('x'))], person),
        ])

        expect(engine.list().length).toBe(2)
        expect(engine.list({ root: true }).map(r => r.id.value)).toEqual([`${EX}p1`])
        expect(engine.list({ shape: ADDRESS }).map(r => r.id.value)).toEqual([`${EX}a1`])
        expect(engine.list({ class: iri('Person') }).map(r => r.id.value)).toEqual([`${EX}p1`])
    })

    it('previews a save on a copy without touching the original', () => {
        const engine = new RDFAuthoring()
        const person = iri('p1')
        engine.loadExisting([quad(person, iri('name'), literal('Old')), quad(person, iri('extra'), literal('kept'))])

        const preview = engine.clone()
        preview.save(person, [draft(person, PERSON, ['name'], [quad(person, iri('name'), literal('New'))])])

        expect(triples(preview)).toEqual(['p1 extra "kept"', 'p1 name "New"'])
        expect(triples(engine)).toEqual(['p1 extra "kept"', 'p1 name "Old"'])
    })

    it('tells whether a resource is the root or owned by it', () => {
        const engine = new RDFAuthoring()
        const person = iri('p1')
        const address = iri('a1')
        const other = iri('p2')
        engine.save(person, [
            draft(person, PERSON, ['address'], [quad(person, iri('address'), address)]),
            draft(address, ADDRESS, ['city'], [quad(address, iri('city'), literal('x'))], person),
        ])
        engine.save(other, [draft(other, PERSON, ['name'], [quad(other, iri('name'), literal('B'))])])
        expect(engine.isWithin(person, person)).toBe(true)
        expect(engine.isWithin(address, person)).toBe(true)
        expect(engine.isWithin(other, person)).toBe(false)
        expect(engine.isWithin(person, address)).toBe(false)
    })

    it('builds a validation dataset without the resource being edited and what it owns', () => {
        const engine = new RDFAuthoring()
        const person = iri('p1')
        const address = iri('a1')
        const other = iri('p2')
        engine.save(person, [
            draft(person, PERSON, ['address'], [quad(person, iri('address'), address)]),
            draft(address, ADDRESS, ['city'], [quad(address, iri('city'), literal('x'))], person),
        ])
        engine.save(other, [draft(other, PERSON, ['name'], [quad(other, iri('name'), literal('B'))])])

        const dataset = engine.datasetWithout(person)

        expect(dataset.getQuads(null, null, null, null).map(q => q.subject.value)).toEqual([`${EX}p2`])
        expect(triples(engine).length).toBe(3)
    })

    it('reports subjects no shape has claimed and stops reporting them once bound', () => {
        const engine = new RDFAuthoring()
        engine.loadExisting([quad(iri('p1'), iri('name'), literal('A')), quad(blankNode('b'), iri('name'), literal('B'))])
        expect(engine.unboundSubjects().length).toBe(2)
        engine.bind(iri('p1'), PERSON, { root: true })
        expect(engine.unboundSubjects().map(s => s.termType)).toEqual(['BlankNode'])
        expect(engine.list({ root: true }).map(r => r.id.value)).toEqual([`${EX}p1`])
    })

    it('notifies subscribers on every change until they unsubscribe', () => {
        const engine = new RDFAuthoring()
        let calls = 0
        const unsubscribe = engine.subscribe(() => { calls++ })
        const person = iri('p1')
        engine.save(person, [draft(person, PERSON, ['name'], [quad(person, iri('name'), literal('A'))])])
        engine.deleteResource(person)
        expect(calls).toBe(2)
        unsubscribe()
        engine.loadExisting([quad(person, iri('name'), literal('A'))])
        expect(calls).toBe(2)
    })

    it('writes into the configured named graph', () => {
        const graph = namedNode('urn:values')
        const engine = new RDFAuthoring(undefined, graph)
        const person = iri('p1')
        engine.save(person, [draft(person, PERSON, ['name'], [quad(person, iri('name'), literal('A'))])])
        expect(engine.store.getQuads(null, null, null, null).map(q => q.graph.value)).toEqual(['urn:values'])
    })
})
