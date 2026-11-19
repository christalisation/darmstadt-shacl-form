// @vitest-environment happy-dom

// Characterisation tests for defects found by the 2026-11-13 audit and
// re-verified on dev2-cleanup. Each test states the DESIRED behaviour and is
// registered with `it.fails` while the defect exists: the suite stays green,
// and fixing a defect makes its test report "expected to fail", which is the
// signal to switch it to a plain `it`.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { DataFactory } from 'n3'
import { readFileSync } from 'node:fs'
import { defineShaclForm, renderForm, restoreDom, sleep } from './support/dom-form'
import { resolveShaclOrConstraintOnNode } from '../src/dom-form/constraints'

const EX = 'http://example.org/'
const SHP = 'http://w3id.org/rml/shapes/'
const { namedNode } = DataFactory

const PREFIXES = `
    @prefix ex: <${EX}> .
    @prefix sh: <http://www.w3.org/ns/shacl#> .
    @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
    @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
`

type AnyForm = HTMLElement & { config: any, form: HTMLFormElement, nodeRegistry: any }

async function render(attributes: Record<string, string>): Promise<AnyForm> {
    return await renderForm(attributes) as unknown as AnyForm
}

function rmlShapes(): string {
    return ['rml/core-authoring.ttl', 'rml/io.ttl', 'rml/authoring-overlay.ttl']
        .map(path => readFileSync(path, 'utf8'))
        .join('\n\n')
}

describe('open defects (characterisation)', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren() })

    describe('C2 recursive shapes must not crash the form', () => {
        const variants: Record<string, string> = {
            'sh:class on the shape itself': `
                ex:PersonShape a sh:NodeShape ; sh:targetClass ex:Person ;
                    sh:property [ sh:path ex:knows ; sh:class ex:Person ] .`,
            'sh:node on the shape itself': `
                ex:PersonShape a sh:NodeShape ; sh:targetClass ex:Person ;
                    sh:property [ sh:path ex:name ; sh:datatype xsd:string ] ,
                                [ sh:path ex:knows ; sh:node ex:PersonShape ] .`,
            'sh:node on the shape itself without target': `
                ex:PersonShape a sh:NodeShape ;
                    sh:property [ sh:path ex:name ; sh:datatype xsd:string ] ,
                                [ sh:path ex:knows ; sh:node ex:PersonShape ] .`,
            'mutual sh:node cycle': `
                ex:PersonShape a sh:NodeShape ; sh:targetClass ex:Person ;
                    sh:property [ sh:path ex:name ; sh:datatype xsd:string ] ,
                                [ sh:path ex:worksFor ; sh:node ex:OrgShape ] .
                ex:OrgShape a sh:NodeShape ; sh:targetClass ex:Org ;
                    sh:property [ sh:path ex:name ; sh:datatype xsd:string ] ,
                                [ sh:path ex:employs ; sh:node ex:PersonShape ] .`,
        }
        for (const [name, shapes] of Object.entries(variants)) {
            it(`renders a form for: ${name}`, async () => {
                const form = await render({ 'data-shapes': PREFIXES + shapes, 'data-shape-subject': `${EX}PersonShape` })
                expect(form.form.textContent).not.toContain('RangeError')
                expect(form.shadowRoot!.querySelector('shacl-node')).not.toBeNull()
            })
        }
    })

    describe('S2/S3 choice of the node shape behind sh:class', () => {
        it('prefers the shape that composes the others when several shapes share a target class', async () => {
            // The properties-only shape is declared first on purpose.
            const shapes = `${PREFIXES}
                ex:InnerShape a sh:NodeShape ; sh:targetClass ex:T ;
                    sh:property [ sh:path ex:a ; sh:datatype xsd:string ] .
                ex:OuterShape a sh:NodeShape ; sh:targetClass ex:T ; sh:and ( ex:InnerShape ) .
                ex:HolderShape a sh:NodeShape ; sh:property [ sh:path ex:t ; sh:class ex:T ] .`
            const form = await render({ 'data-shapes': shapes, 'data-shape-subject': `${EX}HolderShape` })
            expect(form.config.shaclShapes.findNodeShapeByTargetClass(namedNode(`${EX}T`))?.value).toBe(`${EX}OuterShape`)
        })

        it('does not replace the declared shape by an unrelated shape with the same target class (RML parentTriplesMap)', async () => {
            const form = await render({
                'data-shapes': rmlShapes(),
                'data-shape-subject': `${SHP}RMLRefObjectMapShape`,
                'data-ignore-owl-imports': '',
            })
            const refObjectMap = form.config.formShapes.getNodeShape(namedNode(`${SHP}RMLRefObjectMapShape`))
            const parent = refObjectMap.properties.find((p: any) => p.writablePath?.value === 'http://w3id.org/rml/parentTriplesMap')
            expect(parent.nodeShape.value).toBe(`${SHP}RMLTriplesMapShape`)
            expect(parent.compatibleNodeShapes).toEqual([])
        })
    })

    describe('D2 cardinality with data-collapse', () => {
        it('stops offering "add" once sh:maxCount nested values exist', async () => {
            const shapes = `${PREFIXES}
                ex:PersonShape a sh:NodeShape ; sh:targetClass ex:Person ;
                    sh:property [ sh:path ex:address ; sh:node ex:AddressShape ; sh:maxCount 2 ] .
                ex:AddressShape a sh:NodeShape ; sh:targetClass ex:Address ;
                    sh:property [ sh:path ex:city ; sh:datatype xsd:string ] .`
            const form = await render({
                'data-shapes': shapes,
                'data-shape-subject': `${EX}PersonShape`,
                'data-values-namespace': `${EX}data/`,
                'data-collapse': 'open',
            })
            const property = form.shadowRoot!.querySelector('shacl-property') as HTMLElement & { addPropertyInstance: () => void, updateControls: () => void }
            property.addPropertyInstance()
            property.addPropertyInstance()
            property.addPropertyInstance()
            property.updateControls()
            await sleep(20)
            expect(property.classList.contains('may-add')).toBe(false)
        })
    })

    describe('D3 locating validation errors inside the data-collapse wrapper', () => {
        it('finds the instances of a collapsed node-valued property', async () => {
            const shapes = `${PREFIXES}
                ex:PersonShape a sh:NodeShape ; sh:targetClass ex:Person ;
                    sh:property [ sh:path ex:address ; sh:node ex:AddressShape ; sh:maxCount 3 ] .
                ex:AddressShape a sh:NodeShape ; sh:targetClass ex:Address ;
                    sh:property [ sh:path ex:city ; sh:datatype xsd:string ] .`
            const form = await render({
                'data-shapes': shapes,
                'data-shape-subject': `${EX}PersonShape`,
                'data-values-namespace': `${EX}data/`,
                'data-collapse': 'open',
            })
            const property = form.shadowRoot!.querySelector('shacl-property') as HTMLElement & { addPropertyInstance: () => void }
            property.addPropertyInstance()
            property.addPropertyInstance()
            expect(property.querySelector(':scope > details.collapsible')).not.toBeNull()
            const root = form.shadowRoot!.querySelector('shacl-node') as HTMLElement
            const found = (form as any).findInvalidElementsForPaths(root.dataset.nodeId, [{ id: `${EX}address` }])
            expect(found.length).toBe(2)
        })
    })

    describe('H1/H3 legacy interpretation path', () => {
        it.fails('reads decimal bounds without truncation in the raw-quad fallback', async () => {
            const shapes = `${PREFIXES}
                ex:S a sh:NodeShape ; sh:property ex:P .
                ex:P sh:path ex:v ; sh:datatype xsd:decimal ; sh:minInclusive 0.5 ; sh:maxInclusive 2.5 .`
            const form = await render({ 'data-shapes': shapes, 'data-shape-subject': `${EX}S` })
            const property = form.shadowRoot!.querySelector('shacl-property') as any
            const legacy = property.template.clone().merge(form.config.store.getQuads(property.template.id, null, null, null))
            expect([legacy.minInclusive, legacy.maxInclusive]).toEqual([0.5, 2.5])
        })

        it.fails('matches a logical branch when any of its properties has a value', async () => {
            const shapes = `${PREFIXES}
                ex:S a sh:NodeShape ;
                    sh:or ( [ sh:property [ sh:path ex:a ; sh:datatype xsd:string ] ]
                            [ sh:property [ sh:path ex:b ; sh:datatype xsd:string ] , [ sh:path ex:c ; sh:datatype xsd:string ] ] ) .`
            const values = `${PREFIXES} ex:x ex:b "only b" .`
            const form = await render({ 'data-shapes': shapes, 'data-values': values, 'data-shape-subject': `${EX}S` })
            const branches = form.config.formShapes.getNodeShape(namedNode(`${EX}S`)).logicalAlternatives[0].shapes
            const resolved = resolveShaclOrConstraintOnNode(branches, namedNode(`${EX}x`), form.config)
            expect(resolved.length).toBe(2)
        })
    })
})
