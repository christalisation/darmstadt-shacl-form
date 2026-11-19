// @vitest-environment happy-dom

// The form hands saved and loaded data to the RDFAuthoring engine; these tests
// check what that changes for the user: what is exported, what is validated and
// what survives an edit.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { DataFactory } from 'n3'
import { commitActiveRoot, defineShaclForm, renderForm, restoreDom, selectRootShape, setEditorValue, sleep, TestForm } from './support/dom-form'

const EX = 'http://example.org/'
const { namedNode } = DataFactory

const PREFIXES = `
    @prefix ex: <${EX}> .
    @prefix sh: <http://www.w3.org/ns/shacl#> .
    @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
`

const SHAPES = `${PREFIXES}
    ex:PersonShape a sh:NodeShape ; sh:targetClass ex:Person ; sh:name "Person" ;
        sh:property [ sh:path ex:name ; sh:datatype xsd:string ; sh:minCount 1 ] ;
        sh:property [ sh:path ex:address ; sh:node ex:AddressShape ] .
    ex:AddressShape a sh:NodeShape ; sh:targetClass ex:Address ; sh:name "Address" ;
        sh:property [ sh:path ex:city ; sh:datatype xsd:string ] .
`

type AnyForm = TestForm & { config: any, nodeRegistry: any, validate: (ignoreEmpty?: boolean, includeEmpty?: boolean) => Promise<{ conforms: boolean }> }

function objectsOf(form: TestForm, subject: string, predicate: string): string[] {
    return form.toRDF().getQuads(namedNode(subject), namedNode(predicate), null, null).map(q => q.object.value)
}

describe('RDFAuthoring engine behind the form', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => document.body.replaceChildren())

    it('forgets the nodes of a removed nested instance', async () => {
        const form = await renderForm({ 'data-shapes': SHAPES, 'data-shape-subject': `${EX}PersonShape`, 'data-values-namespace': `${EX}data/` }) as AnyForm
        const address = form.shadowRoot!.querySelectorAll<any>('shacl-property')[1]
        address.addPropertyInstance()
        const nested = address.querySelector('shacl-node')
        const nestedId = nested.nodeId.id
        expect(form.nodeRegistry.findNodeById(nestedId)).toBe(nested)

        address.querySelector(':scope > .property-instance > .remove-button').click()
        await sleep(300)

        expect(form.nodeRegistry.findNodeById(nestedId)).toBeUndefined()
    })

    it('exports the data it validates, including loaded resources no root is bound to', async () => {
        const values = `${PREFIXES} ex:other a ex:Person ; ex:name "Not edited here" .`
        const form = await renderForm({ 'data-shapes': SHAPES, 'data-values': values, 'data-shape-subject': `${EX}PersonShape`, 'data-values-namespace': `${EX}data/` }) as AnyForm
        expect(objectsOf(form, `${EX}other`, `${EX}name`)).toEqual(['Not edited here'])
    })

    it('keeps the data the shape does not describe when a loaded resource is edited', async () => {
        const values = `${PREFIXES} ex:p1 a ex:Person ; ex:name "Alice" ; ex:nickname "kept, no field for it" .`
        const form = await renderForm({ 'data-shapes': SHAPES, 'data-values': values, 'data-values-subject': `${EX}p1` }) as AnyForm

        await setEditorValue(form.shadowRoot!, `${EX}name`, 'Alicia')

        expect(objectsOf(form, `${EX}p1`, `${EX}name`)).toEqual(['Alicia'])
        expect(objectsOf(form, `${EX}p1`, `${EX}nickname`)).toEqual(['kept, no field for it'])
    })

    it('drops a value that the user removed from a loaded resource', async () => {
        const values = `${PREFIXES} ex:p1 a ex:Person ; ex:name "Alice" ; ex:address [ a ex:Address ; ex:city "Liege" ] .`
        const form = await renderForm({ 'data-shapes': SHAPES, 'data-values': values, 'data-values-subject': `${EX}p1` }) as AnyForm
        expect(objectsOf(form, `${EX}p1`, `${EX}address`).length).toBe(1)

        const address = form.shadowRoot!.querySelectorAll<any>('shacl-property')[1]
        address.querySelector(':scope > .property-instance > .remove-button').click()
        await sleep(300)

        expect(objectsOf(form, `${EX}p1`, `${EX}address`)).toEqual([])
        expect(form.toRDF().getQuads(null, namedNode(`${EX}city`), null, null)).toEqual([])
    })

    it('binds a loaded nested node that carries no rdf:type', async () => {
        const values = `${PREFIXES} ex:p1 a ex:Person ; ex:name "Alice" ; ex:address [ ex:city "Liege" ] .`
        const form = await renderForm({ 'data-shapes': SHAPES, 'data-values': values, 'data-values-subject': `${EX}p1` }) as AnyForm

        expect(objectsOf(form, `${EX}p1`, `${EX}address`).length).toBe(1)
        expect(form.toRDF().getQuads(null, namedNode(`${EX}city`), null, null).map(q => q.object.value)).toEqual(['Liege'])
    })

    it('does not bind a nested node typed with another class', async () => {
        const values = `${PREFIXES} ex:p1 a ex:Person ; ex:name "Alice" ; ex:address [ a ex:Other ; ex:city "Liege" ] .`
        const form = await renderForm({ 'data-shapes': SHAPES, 'data-values': values, 'data-values-subject': `${EX}p1` }) as AnyForm

        expect(form.shadowRoot!.querySelectorAll('shacl-property')[1].querySelector('shacl-node')).toBeNull()
    })

    it('validates what it exports: a loaded resource that breaks a shape makes the report fail', async () => {
        const values = `${PREFIXES} ex:bad a ex:Person .`
        const form = await renderForm({ 'data-shapes': SHAPES, 'data-values': values, 'data-shape-subject': `${EX}PersonShape`, 'data-values-namespace': `${EX}data/` }) as AnyForm
        const draft = await selectRootShape(form, 'Person')
        await setEditorValue(draft, `${EX}name`, 'Alice')

        const report = await form.validate(false, true)

        expect(objectsOf(form, `${EX}bad`, 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type')).toEqual([`${EX}Person`])
        expect(report.conforms).toBe(false)
    })

    it('registers a saved root in the engine, owning its nested resource', async () => {
        const form = await renderForm({ 'data-shapes': SHAPES, 'data-shape-subject': `${EX}PersonShape`, 'data-values-namespace': `${EX}data/` }) as AnyForm
        await setEditorValue(form.shadowRoot!, `${EX}name`, 'Alice')
        const address = form.shadowRoot!.querySelectorAll<any>('shacl-property')[1]
        address.addPropertyInstance()
        await setEditorValue(address, `${EX}city`, 'Liege')

        await commitActiveRoot(form)

        const engine = form.config.authoring
        expect(engine.list({ root: true }).map((r: any) => r.shape.value)).toEqual([`${EX}PersonShape`])
        const nested = engine.list({ root: false })
        expect(nested.map((r: any) => r.shape.value)).toEqual([`${EX}AddressShape`])
        expect(nested[0].owner.value).toBe(engine.list({ root: true })[0].id.value)
        expect(form.toRDF().getQuads(null, namedNode(`${EX}city`), null, null).length).toBe(1)
    })
})
