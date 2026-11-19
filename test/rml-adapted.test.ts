// @vitest-environment happy-dom

// rml/core-io-adapted.ttl is rml/core-io.ttl plus the changes its header lists
// (DD-001 option D, and non-validating form hints). These tests pin that down:
// no other quad may differ, every added quad must be a form hint, and the form
// must behave as the adaptation intends.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Parser, Store } from 'n3'
import { Term } from '@rdfjs/types'
import { readFileSync } from 'node:fs'
import { defineShaclForm, renderForm, restoreDom, TestForm } from './support/dom-form'

const RML = 'http://w3id.org/rml/'
const SHP = `${RML}shapes/`
const SH = 'http://www.w3.org/ns/shacl#'
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#'

const read = (file: string) => readFileSync(file, 'utf8')
const store = (file: string) => new Store(new Parser().parse(read(file)))

/** Quads as strings, with blank nodes replaced by what they contain, so that two files can be compared. */
function facts(source: Store, ignore: Set<string>): Set<string> {
    const memo = new Map<string, string>()
    const signature = (term: Term): string => {
        if (term.termType === 'Literal') {
            return `"${term.value}"${term.language || term.datatype.value}`
        }
        if (term.termType !== 'BlankNode') {
            return term.value
        }
        const known = memo.get(term.value)
        if (known !== undefined) {
            return known
        }
        memo.set(term.value, '[cycle]')
        const parts = source.getQuads(term, null, null, null)
            .filter(quad => !ignore.has(quad.predicate.value))
            .map(quad => `${quad.predicate.value}=${signature(quad.object)}`)
            .sort()
        const result = `[${parts.join(';')}]`
        memo.set(term.value, result)
        return result
    }
    return new Set(source.getQuads(null, null, null, null)
        .filter(quad => !ignore.has(quad.predicate.value))
        .map(quad => `${signature(quad.subject)} ${quad.predicate.value} ${signature(quad.object)}`))
}

/** The named node shape that contains a property shape, directly or through an sh:and list. */
function owningShape(source: Store, node: Term): string {
    const seen = new Set<string>()
    const queue = [node]
    while (queue.length) {
        const current = queue.shift()!
        if (current.termType === 'NamedNode' && source.countQuads(current, `${RDF}type`, `${SH}NodeShape`, null) > 0) {
            return current.value.replace(SHP, '')
        }
        for (const parent of source.getSubjects(null, current, null)) {
            if (!seen.has(parent.value)) {
                seen.add(parent.value)
                queue.push(parent)
            }
        }
    }
    return '?'
}

function hintsOf(source: Store): string[] {
    return source.getQuads(null, null, null, null)
        .filter(quad => quad.predicate.value === `${SH}name` || quad.predicate.value === `${SH}order`)
        .map(quad => {
            const label = source.getObjects(quad.subject, `${RDFS}label`, null)[0]?.value
                ?? source.getObjects(quad.subject, `${SH}path`, null)[0]?.value.replace(RML, '')
            const owner = quad.subject.termType === 'NamedNode' ? quad.subject.value.replace(SHP, '') : owningShape(source, quad.subject)
            return `${owner} | ${label} | ${quad.predicate.value.replace(SH, 'sh:')} ${quad.object.value}`
        })
        .sort()
}

// [shape, property label (or path), sh:name or undefined, sh:order]: the form hints, as a specification.
const HINTS: Array<[string, string, string | undefined, number]> = [
    ['RMLTriplesMapPropertiesShape', 'logicalSource', undefined, 10],
    ['RMLTriplesMapPropertiesShape', 'subjectMap/subject/quotedTriplesMap', 'Subject', 20],
    ['RMLTriplesMapPropertiesShape', 'predicateObjectMap', undefined, 30],
    ['RMLTriplesMapPropertiesShape', 'baseIRI', undefined, 40],
    ['RMLPredicateObjectMapShape', 'predicate/predicateMap', 'Predicate', 10],
    ['RMLPredicateObjectMapShape', 'object/objectMap/quotedTriplesMap', 'Object', 20],
    ['RMLGraphMapPropertiesShape', 'graph/graphMap', 'Graph', 90],
    ['RMLLogicalSourceShape', 'rml:source', 'source', 10],
    ['RMLIterableShape', 'rml:referenceFormulation', 'referenceFormulation', 20],
    ['RMLIterableShape', 'rml:iterator', 'iterator', 30],
    ['RMLSourceShape', 'rml:compression', 'compression', 30],
    ['RMLSourceShape', 'rml:encoding', 'encoding', 40],
    ['RMLSourceShape', 'rml:null', 'null', 50],
    ['RMLRelativePathSourceShape', 'rml:path', 'path', 10],
    ['RMLRelativePathSourceShape', 'rml:root', 'root', 20],
    ['RMLLogicalTargetShape', 'rml:target', 'target', 10],
    ['RMLTargetShape', 'rml:serialization', 'serialization', 10],
    ['RMLTargetShape', 'rml:mode', 'mode', 20],
    ['RMLTargetShape', 'rml:compression', 'compression', 30],
    ['RMLTargetShape', 'rml:encoding', 'encoding', 40],
    ['RMLRelativePathTargetShape', 'rml:path', 'path', 10],
    ['RMLRelativePathTargetShape', 'rml:root', 'root', 20],
    ['RMLExpressionMapShape', 'template/constant/reference/functionExecution', 'Value', 10],
    ['RMLTermMapShape', 'termType', undefined, 20],
    ['RMLObjectMapShape', 'languageMap/datatypeMap/language/datatype', 'Language or datatype', 30],
    ['RMLSubjectMapShape', 'class', undefined, 40],
    ['RMLRefObjectMapShape', 'parentTriplesMap', undefined, 10],
    ['RMLJoinShape', 'childMap/child', 'Child', 10],
    ['RMLJoinShape', 'parentMap/parent', 'Parent', 20],
    ['RMLExpressionMapShape', 'returnMap', undefined, 15],
    ['RMLSubjectMapShape', 'termType', undefined, 20],
    ['RMLJoinConditionPropertiesShape', 'joinCondition', undefined, 20],
    ['RMLLogicalTargetPropertiesShape', 'logicalTarget', undefined, 80],
]

describe('rml/core-io-adapted.ttl against rml/core-io.ttl', () => {
    it('is the same graph apart from the retired NonAssertedTriplesMap target (DD-001)', () => {
        const ignore = new Set([`${SH}name`, `${SH}order`])
        const base = facts(store('rml/core-io.ttl'), ignore)
        const adapted = facts(store('rml/core-io-adapted.ttl'), ignore)

        const removed = [...base].filter(fact => !adapted.has(fact))
        const added = [...adapted].filter(fact => !base.has(fact))

        expect(removed).toEqual([`${SHP}RMLTriplesMapPropertiesShape ${SH}targetClass ${RML}NonAssertedTriplesMap`])
        expect(added).toEqual([])
    })

    it('adds exactly the documented sh:name and sh:order hints, and nothing else', () => {
        const base = hintsOf(store('rml/core-io.ttl'))
        expect(base).toEqual([])

        const expected = HINTS.flatMap(([shape, label, name, order]) => [
            ...(name ? [`${shape} | ${label} | sh:name ${name}`] : []),
            `${shape} | ${label} | sh:order ${order}`,
        ])
        // two property shapes of RMLSourceShape carry the same label, so their hints appear twice
        const actual = [...new Set(hintsOf(store('rml/core-io-adapted.ttl')))]
        expect(actual).toEqual([...new Set(expected)].sort())
    })

    it('is the same graph as the three active fixtures once the adaptation is set aside', () => {
        const three = new Store(new Parser().parse(['rml/core-authoring.ttl', 'rml/io.ttl', 'rml/authoring-overlay.ttl'].map(read).join('\n\n')))
        const ignore = new Set([`${SH}name`, `${SH}order`])
        const a = facts(three, ignore)
        const b = facts(store('rml/core-io-adapted.ttl'), ignore)
        expect([...a].filter(fact => !b.has(fact)).length).toBe(1)
        expect([...b].filter(fact => !a.has(fact)).length).toBe(0)
    })
})

describe('the form with rml/core-io-adapted.ttl', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren() })

    const shapes = read('rml/core-io-adapted.ttl')
    const open = (shape: string, extra: Record<string, string> = {}) => renderForm({
        'data-shapes': shapes,
        'data-shape-subject': `${SHP}${shape}`,
        'data-values-namespace': 'http://example.org/',
        'data-ignore-owl-imports': '',
        ...extra,
    }) as Promise<TestForm>

    it('passes the SHACL-SHACL check of the shapes graph and renders', async () => {
        const form = await open('RMLTriplesMapShape')
        expect(form.shadowRoot!.querySelector('shacl-node')).not.toBeNull()
        expect(form.shadowRoot!.textContent).not.toContain('not well-formed')
    })

    it('shows the TriplesMap fields in reading order, with readable labels', async () => {
        const form = await open('RMLTriplesMapShape')
        const properties = [...form.shadowRoot!.querySelectorAll<any>('shacl-node > shacl-property')]
            .map(property => ({ label: property.template.label as string, order: property.template.order as number }))
            .sort((a, b) => a.order - b.order)
        expect(properties.map(p => p.label)).toEqual(['logicalSource', 'Subject', 'predicateObjectMap', 'baseIRI'])
    })

    for (const shape of [
        'RMLTriplesMapShape', 'RMLLogicalSourceShape', 'RMLSubjectMapShape', 'RMLPredicateObjectMapShape', 'RMLObjectMapShape',
        'RMLRefObjectMapShape', 'RMLJoinShape', 'RMLSourceShape', 'RMLRelativePathSourceShape',
        'RMLLogicalTargetShape', 'RMLTargetShape', 'RMLRelativePathTargetShape',
    ]) {
        it(`orders every field shown for ${shape}`, async () => {
            const form = await open(shape)
            const unordered = [...form.shadowRoot!.querySelectorAll<any>('shacl-node > shacl-property')]
                .filter(property => property.template.order === undefined)
                .map(property => property.template.label)
            // a field without sh:order would jump ahead of the ordered ones
            expect(unordered).toEqual([])
        })
    }

    it('types an authored TriplesMap with rml:TriplesMap only', async () => {
        const mapping = `@prefix rml: <${RML}> . @prefix ex: <http://example.com/> .
            ex:TM1 a rml:TriplesMap ; rml:subject ex:s ;
                rml:logicalSource [ rml:source "a.csv" ; rml:referenceFormulation rml:CSV ] .`
        const form = await open('RMLTriplesMapShape', { 'data-values': mapping, 'data-values-subject': 'http://example.com/TM1' })
        const types = form.toRDF().getQuads('http://example.com/TM1', `${RDF}type`, null, null).map(quad => quad.object.value)
        expect(types).toEqual([`${RML}TriplesMap`])
    })
})
