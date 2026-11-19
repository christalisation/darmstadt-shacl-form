// @vitest-environment happy-dom

// Reloading a hand-written RML mapping: every part of it must come back out of the form.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { defineShaclForm, renderForm, restoreDom, TestForm } from './support/dom-form'

const RML = 'http://w3id.org/rml/'
const SHP = 'http://w3id.org/rml/shapes/'
const PREFIXES = `
    @prefix rml: <${RML}> .
    @prefix ex: <http://example.com/> .
    @prefix foaf: <http://xmlns.com/foaf/0.1/> .
`

function rmlShapes(): string {
    return ['rml/core-authoring.ttl', 'rml/io.ttl', 'rml/authoring-overlay.ttl'].map(path => readFileSync(path, 'utf8')).join('\n\n')
}

async function reload(mapping: string) {
    const warnings: string[] = []
    const spy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { warnings.push(args.map(arg => typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' ')) })
    const form = await renderForm({
        'data-shapes': rmlShapes(),
        'data-shape-subject': `${SHP}RMLTriplesMapShape`,
        'data-values': mapping,
        'data-values-subject': 'http://example.com/TM1',
        'data-values-namespace': 'http://example.org/',
        'data-ignore-owl-imports': '',
    }) as TestForm
    spy.mockRestore()
    const predicates = form.toRDF().getQuads(null, null, null, null).map(q => q.predicate.value.replace(RML, 'rml:').replace('http://www.w3.org/1999/02/22-rdf-syntax-ns#', 'rdf:').replace('http://xmlns.com/foaf/0.1/', 'foaf:'))
    return {
        predicates,
        // nodes the form really renders for the mapping, as opposed to data it merely kept
        renderedNodes: form.shadowRoot!.querySelectorAll('shacl-node').length,
        // loaded values the form kept without being able to show them
        keptUnshown: warnings.filter(warning => warning.startsWith('kept ')),
    }
}

const EXPECTED_PREDICATES = [
    'rml:logicalSource', 'rml:source', 'rml:referenceFormulation', 'rml:iterator',
    'rml:subjectMap', 'rml:template',
    'rml:predicateObjectMap', 'rml:predicate', 'rml:objectMap', 'rml:reference',
]

describe('reloading a hand-written RML mapping', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => document.body.replaceChildren())

    it('keeps every part of a mapping whose nested nodes have no rdf:type', async () => {
        const { predicates, renderedNodes, keptUnshown } = await reload(`${PREFIXES}
            ex:TM1 a rml:TriplesMap ;
                rml:logicalSource [ rml:source "student.json" ; rml:referenceFormulation rml:JSONPath ; rml:iterator "$.students[*]" ] ;
                rml:subjectMap [ rml:template "http://example.com/{Name}" ] ;
                rml:predicateObjectMap [ rml:predicate foaf:name ; rml:objectMap [ rml:reference "Name" ] ] .`)
        for (const expected of EXPECTED_PREDICATES) {
            expect(predicates, `missing ${expected}`).toContain(expected)
        }
        // TriplesMap, LogicalSource, SubjectMap, PredicateObjectMap and ObjectMap are all edited, not just kept
        expect(renderedNodes).toBeGreaterThanOrEqual(5)
        // the only thing the RML shapes cannot show is the string form of rml:source
        expect(keptUnshown.every(warning => warning.includes(`${RML}source`) && !warning.includes(`${RML}subjectMap`))).toBe(true)
    })

    it('keeps every part of a fully typed mapping', async () => {
        const { predicates, renderedNodes, keptUnshown } = await reload(`${PREFIXES}
            ex:TM1 a rml:TriplesMap ;
                rml:logicalSource [ a rml:LogicalSource ; rml:source "student.json" ; rml:referenceFormulation rml:JSONPath ; rml:iterator "$.students[*]" ] ;
                rml:subjectMap [ a rml:SubjectMap ; rml:template "http://example.com/{Name}" ] ;
                rml:predicateObjectMap [ a rml:PredicateObjectMap ; rml:predicate foaf:name ; rml:objectMap [ a rml:ObjectMap ; rml:reference "Name" ] ] .`)
        for (const expected of EXPECTED_PREDICATES) {
            expect(predicates, `missing ${expected}`).toContain(expected)
        }
        // TriplesMap, LogicalSource, SubjectMap, PredicateObjectMap and ObjectMap are all edited, not just kept
        expect(renderedNodes).toBeGreaterThanOrEqual(5)
        // the only thing the RML shapes cannot show is the string form of rml:source
        expect(keptUnshown.every(warning => warning.includes(`${RML}source`) && !warning.includes(`${RML}subjectMap`))).toBe(true)
    })
})
