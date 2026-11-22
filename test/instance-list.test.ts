// @vitest-environment happy-dom

// The instance list: several shapes to create instances of, and every saved or
// loaded instance can be reopened, changed, referenced and deleted.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DataFactory, Parser } from 'n3'
import { isomorphic } from 'rdf-isomorphic'
import { commitActiveRoot, defineShaclForm, renderForm, restoreDom, reuseNode, selectRootShape, setEditorValue, sleep, TestForm } from './support/dom-form'

const EX = 'http://example.org/'
const { namedNode } = DataFactory

const PREFIXES = `
    @prefix ex: <${EX}> .
    @prefix sh: <http://www.w3.org/ns/shacl#> .
    @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
`

// Two kinds of instance that point at each other, so that creation order must not matter.
const SHAPES = `${PREFIXES}
    ex:PersonShape a sh:NodeShape ; sh:targetClass ex:Person ; sh:name "Person" ;
        sh:property [ sh:path ex:name ; sh:datatype xsd:string ; sh:minCount 1 ] ;
        sh:property [ sh:path ex:worksFor ; sh:class ex:Org ; sh:node ex:OrgShape ] .
    ex:OrgShape a sh:NodeShape ; sh:targetClass ex:Org ; sh:name "Org" ;
        sh:property [ sh:path ex:name ; sh:datatype xsd:string ; sh:minCount 1 ] ;
        sh:property [ sh:path ex:employs ; sh:class ex:Person ; sh:node ex:PersonShape ] .
`

type AnyForm = TestForm & { config: any, nodeRegistry: any, validate: (a?: boolean, b?: boolean) => Promise<{ conforms: boolean }> }

const OPTIONS = { 'data-shapes': SHAPES, 'data-shape-subject': `${EX}PersonShape ${EX}OrgShape`, 'data-values-namespace': `${EX}data/` }

function listItems(form: TestForm, group: string): string[] {
    const section = [...form.shadowRoot!.querySelectorAll('.instance-group')].find(g => g.querySelector('h3')?.textContent?.trim() === group)
    return [...(section?.querySelectorAll('.instance-item .instance-label') || [])].map(label => label.textContent || '')
}

function clickIn(form: TestForm, group: string, selector: string, index = 0) {
    const section = [...form.shadowRoot!.querySelectorAll('.instance-group')].find(g => g.querySelector('h3')?.textContent?.trim() === group)!
    ;(section.querySelectorAll<HTMLElement>(`.instance-item ${selector}`)[index]).click()
}

async function createNamed(form: TestForm, shape: string, name: string) {
    const draft = await selectRootShape(form, shape)
    await setEditorValue(draft, `${EX}name`, name)
    await commitActiveRoot(form)
}

describe('instance list', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks() })
    beforeEach(() => { (window as any).confirm = vi.fn().mockReturnValue(true) })

    it('lists every shape to create and returns to the list after saving', async () => {
        const form = await renderForm(OPTIONS) as AnyForm
        expect([...form.shadowRoot!.querySelectorAll('.instance-group h3')].map(h => h.textContent)).toEqual(['Person', 'Org'])

        await createNamed(form, 'Person', 'Alice')

        expect(form.shadowRoot!.querySelector('.instance-list')).not.toBeNull()
        expect(listItems(form, 'Person').length).toBe(1)
        expect(listItems(form, 'Org')).toEqual([])
    })

    it('reopens a saved instance, changes it and keeps its identity', async () => {
        const form = await renderForm(OPTIONS) as AnyForm
        await createNamed(form, 'Person', 'Alice')
        const id = form.config.authoring.list({ root: true })[0].id.value

        clickIn(form, 'Person', '.edit-instance-button')
        await sleep(50)
        const draft = form.shadowRoot!.querySelector('shacl-node') as any
        expect(draft.nodeId.value).toBe(id)
        await setEditorValue(draft, `${EX}name`, 'Alicia')
        form.shadowRoot!.querySelector<HTMLElement>('.commit-root-button')!.click()
        await sleep(400)

        const names = form.toRDF().getQuads(namedNode(id), namedNode(`${EX}name`), null, null).map(q => q.object.value)
        expect(names).toEqual(['Alicia'])
        expect(form.config.authoring.list({ root: true }).length).toBe(1)
    })

    it('lets two instances point at each other, whichever is created first', async () => {
        const form = await renderForm(OPTIONS) as AnyForm
        await createNamed(form, 'Person', 'Alice')
        await createNamed(form, 'Org', 'ACME')
        const [alice] = form.config.authoring.list({ root: true, shape: namedNode(`${EX}PersonShape`) })
        const [acme] = form.config.authoring.list({ root: true, shape: namedNode(`${EX}OrgShape`) })

        // Alice (saved first) now works for ACME (saved second)
        clickIn(form, 'Person', '.edit-instance-button')
        await sleep(50)
        let draft = form.shadowRoot!.querySelector('shacl-node') as HTMLElement
        await reuseNode(draft.querySelectorAll('shacl-property')[1], acme.id)
        form.shadowRoot!.querySelector<HTMLElement>('.commit-root-button')!.click()
        await sleep(400)

        // and ACME employs Alice
        clickIn(form, 'Org', '.edit-instance-button')
        await sleep(50)
        draft = form.shadowRoot!.querySelector('shacl-node') as HTMLElement
        await reuseNode(draft.querySelectorAll('shacl-property')[1], alice.id)
        form.shadowRoot!.querySelector<HTMLElement>('.commit-root-button')!.click()
        await sleep(400)

        const expected = `${PREFIXES}
            <${alice.id.value}> a ex:Person ; ex:name "Alice" ; ex:worksFor <${acme.id.value}> .
            <${acme.id.value}> a ex:Org ; ex:name "ACME" ; ex:employs <${alice.id.value}> .`
        expect(isomorphic(form.toRDF().getQuads(null, null, null, null), new Parser().parse(expected)), form.serialize()).toBe(true)
    })

    it('deletes an instance with the links that pointed at it', async () => {
        const form = await renderForm(OPTIONS) as AnyForm
        await createNamed(form, 'Org', 'ACME')
        const [acme] = form.config.authoring.list({ root: true })
        const draft = await selectRootShape(form, 'Person')
        await setEditorValue(draft, `${EX}name`, 'Alice')
        await reuseNode(draft.querySelectorAll('shacl-property')[1], acme.id)
        await commitActiveRoot(form)
        expect(form.toRDF().getQuads(null, namedNode(`${EX}worksFor`), null, null).length).toBe(1)

        clickIn(form, 'Org', '.delete-instance-button')
        await sleep(50)
        const panel = form.shadowRoot!.querySelector('.delete-panel')!
        expect(panel.textContent).toContain('Delete')
        expect(panel.textContent).toContain('is referenced by')
        // nothing is deleted until a button of the panel is clicked
        expect(listItems(form, 'Org').length).toBe(1)
        form.shadowRoot!.querySelector<HTMLElement>('.delete-confirm-node')!.click()
        await sleep(100)

        expect(listItems(form, 'Org')).toEqual([])
        expect(form.toRDF().getQuads(null, namedNode(`${EX}worksFor`), null, null)).toEqual([])
        expect(form.toRDF().getQuads(namedNode(acme.id.value), null, null, null)).toEqual([])
        expect(listItems(form, 'Person').length).toBe(1)
    })

    it('keeps an instance when the deletion is cancelled', async () => {
        const form = await renderForm(OPTIONS) as AnyForm
        await createNamed(form, 'Org', 'ACME')
        clickIn(form, 'Org', '.delete-instance-button')
        await sleep(50)
        form.shadowRoot!.querySelector<HTMLElement>('.delete-cancel')!.click()
        await sleep(50)
        expect(form.shadowRoot!.querySelector('.delete-panel')).toBeNull()
        expect(listItems(form, 'Org').length).toBe(1)
    })

    describe('deleting an instance that contains a nested node', () => {
        // Alice works for a nested Org created inside her own form: the Org is owned by her.
        async function aliceWithNestedOrg(form: AnyForm) {
            const draft = await selectRootShape(form, 'Person')
            await setEditorValue(draft, `${EX}name`, 'Alice')
            const worksFor = draft.querySelectorAll<any>('shacl-property')[1]
            worksFor.addPropertyInstance()
            await sleep(50)
            await setEditorValue(worksFor.querySelector('shacl-node')!, `${EX}name`, 'Nested Co')
            await commitActiveRoot(form)
        }

        it('offers both deletions and names the nested node', async () => {
            const form = await renderForm(OPTIONS) as AnyForm
            await aliceWithNestedOrg(form)
            clickIn(form, 'Person', '.delete-instance-button')
            await sleep(50)
            const panel = form.shadowRoot!.querySelector('.delete-panel')!
            expect(panel.textContent).toContain('1 nested node')
            expect(panel.querySelector('.delete-confirm-node')!.textContent).toBe('Delete node only')
            expect(panel.querySelector('.delete-confirm-all')!.textContent).toBe('Delete node and 1 nested node')
        })

        it('"Delete node and nested nodes" removes the whole subtree', async () => {
            const form = await renderForm(OPTIONS) as AnyForm
            await aliceWithNestedOrg(form)
            clickIn(form, 'Person', '.delete-instance-button')
            await sleep(50)
            form.shadowRoot!.querySelector<HTMLElement>('.delete-confirm-all')!.click()
            await sleep(100)
            expect(form.toRDF().getQuads(null, null, null, null)).toEqual([])
        })

        it('"Delete node only" keeps the nested node, unlinked, and leaves no dangling link', async () => {
            const form = await renderForm(OPTIONS) as AnyForm
            await aliceWithNestedOrg(form)
            const aliceId = form.config.authoring.list({ root: true })[0].id
            clickIn(form, 'Person', '.delete-instance-button')
            await sleep(50)
            form.shadowRoot!.querySelector<HTMLElement>('.delete-confirm-node')!.click()
            await sleep(100)

            expect(listItems(form, 'Person')).toEqual([])
            const graph = form.toRDF()
            expect(graph.getQuads(null, null, aliceId, null)).toEqual([])
            expect(graph.getQuads(aliceId, null, null, null)).toEqual([])
            // the nested Org is still described, but nothing points at it any more
            expect(graph.getQuads(null, namedNode(`${EX}name`), null, null).map(quad => quad.object.value)).toEqual(['Nested Co'])
            expect(graph.getQuads(null, namedNode(`${EX}worksFor`), null, null)).toEqual([])
        })
    })

    it('lists every loaded instance when no single resource is asked for', async () => {
        const values = `${PREFIXES}
            ex:alice a ex:Person ; ex:name "Alice" .
            ex:bob a ex:Person ; ex:name "Bob" ; ex:nickname "kept" .
            ex:acme a ex:Org ; ex:name "ACME" .`
        const form = await renderForm({ ...OPTIONS, 'data-values': values }) as AnyForm

        expect(listItems(form, 'Person').sort()).toEqual(['alice', 'bob'])
        expect(listItems(form, 'Org')).toEqual(['acme'])
        // all of it is exported, edited or not
        expect(isomorphic(form.toRDF().getQuads(null, null, null, null), new Parser().parse(values))).toBe(true)
    })

    it('edits one loaded instance and leaves the others and unmanaged data alone', async () => {
        const values = `${PREFIXES}
            ex:alice a ex:Person ; ex:name "Alice" .
            ex:bob a ex:Person ; ex:name "Bob" ; ex:nickname "kept" .`
        const form = await renderForm({ ...OPTIONS, 'data-values': values }) as AnyForm
        const bobIndex = listItems(form, 'Person').indexOf('bob')

        clickIn(form, 'Person', '.edit-instance-button', bobIndex)
        await sleep(50)
        await setEditorValue(form.shadowRoot!.querySelector('shacl-node')!, `${EX}name`, 'Robert')
        form.shadowRoot!.querySelector<HTMLElement>('.commit-root-button')!.click()
        await sleep(400)

        const expected = `${PREFIXES}
            ex:alice a ex:Person ; ex:name "Alice" .
            ex:bob a ex:Person ; ex:name "Robert" ; ex:nickname "kept" .`
        expect(isomorphic(form.toRDF().getQuads(null, null, null, null), new Parser().parse(expected)), form.serialize()).toBe(true)
    })

    it('does not resolve a blank node label given as data-values-subject', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const values = `${PREFIXES} ex:alice a ex:Person ; ex:name "Alice" .`
        const form = await renderForm({ ...OPTIONS, 'data-values': values, 'data-values-subject': '_:b1' }) as AnyForm
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('blank node label'))
        expect(listItems(form, 'Person')).toEqual(['alice'])
    })
})
