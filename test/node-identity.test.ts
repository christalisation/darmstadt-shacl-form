// @vitest-environment happy-dom

// How a node is identified in the form: blank node or IRI, the namespace of the
// IRI, nodes with a fixed IRI (sh:targetNode), and the type chip.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { DataFactory } from 'n3'
import { commitActiveRoot, defineShaclForm, renderForm, restoreDom, selectRootShape, setEditorValue, sleep, TestForm } from './support/dom-form'

const EX = 'http://example.org/'
const OTHER = 'http://other.org/ns/'
const { namedNode } = DataFactory

const PREFIXES = `
    @prefix ex: <${EX}> .
    @prefix ns2: <${OTHER}> .
    @prefix sh: <http://www.w3.org/ns/shacl#> .
    @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
`

const nameProperty = 'sh:property [ sh:path ex:name ; sh:datatype xsd:string ]'

type AnyForm = TestForm & { config: any, nodeRegistry: any }

function render(shapes: string, extra: Record<string, string> = {}): Promise<AnyForm> {
    return renderForm({
        'data-shapes': PREFIXES + shapes,
        'data-values-namespace': `${EX}data/`,
        'data-show-node-ids': '',
        ...extra,
    }) as Promise<AnyForm>
}

const root = (form: TestForm) => form.shadowRoot!.querySelector('shacl-node') as any
const rootSubjects = (form: TestForm) => form.toRDF().getQuads(null, namedNode(`${EX}name`), null, null).map(quad => quad.subject)

describe('node identity in the form', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren() })

    describe('blank-node toggle', () => {
        async function toggled(nodeKind: string) {
            return render(`ex:S a sh:NodeShape ; ${nodeKind} ${nameProperty} .`, { 'data-shape-subject': `${EX}S` })
        }

        it('switches a node between an IRI and a blank node when sh:nodeKind allows both', async () => {
            const form = await toggled('sh:nodeKind sh:BlankNodeOrIRI ;')
            const checkbox = () => form.shadowRoot!.querySelector<HTMLInputElement>('.node-id-blank')!
            expect(root(form).nodeId.termType).toBe('NamedNode')
            expect(checkbox().checked).toBe(false)

            checkbox().checked = true
            checkbox().dispatchEvent(new Event('change'))
            await sleep(20)
            expect(root(form).nodeId.termType).toBe('BlankNode')
            expect(form.shadowRoot!.querySelector('.node-id-editor')).toBeNull()
            expect(checkbox().checked).toBe(true)
            await setEditorValue(root(form), `${EX}name`, 'Alice')
            expect(rootSubjects(form)[0].termType).toBe('BlankNode')

            checkbox().checked = false
            checkbox().dispatchEvent(new Event('change'))
            await sleep(20)
            expect(root(form).nodeId.termType).toBe('NamedNode')
            expect(root(form).nodeId.value.startsWith(`${EX}data/`)).toBe(true)
            expect(form.shadowRoot!.querySelector('.node-id-editor')).not.toBeNull()
        })

        it('offers the toggle when sh:nodeKind is not given', async () => {
            const form = await toggled('')
            expect(form.shadowRoot!.querySelector('.node-id-blank')).not.toBeNull()
        })

        it('offers no toggle when sh:nodeKind imposes an IRI', async () => {
            const form = await toggled('sh:nodeKind sh:IRI ;')
            expect(form.shadowRoot!.querySelector('.node-id-blank')).toBeNull()
            expect(root(form).nodeId.termType).toBe('NamedNode')
        })

        it('offers no toggle when sh:nodeKind imposes a blank node', async () => {
            const form = await toggled('sh:nodeKind sh:BlankNode ;')
            expect(form.shadowRoot!.querySelector('.node-id-blank')).toBeNull()
            expect(root(form).nodeId.termType).toBe('BlankNode')
        })
    })

    describe('namespace of the IRI', () => {
        it('rewrites only the namespace part and keeps the local name', async () => {
            const form = await render(`ex:S a sh:NodeShape ; ${nameProperty} .`, { 'data-shape-subject': `${EX}S` })
            const local = root(form).nodeId.value.slice(`${EX}data/`.length)
            const select = form.shadowRoot!.querySelector<HTMLSelectElement>('.node-id-namespace')!
            expect([...select.options].map(option => option.value)).toContain(OTHER)

            select.value = OTHER
            select.dispatchEvent(new Event('change'))
            await sleep(20)

            expect(root(form).nodeId.value).toBe(`${OTHER}${local}`)
            expect(form.shadowRoot!.querySelector<HTMLInputElement>('.node-id-editor')!.value).toBe(`${OTHER}${local}`)
            expect(select.value).toBe(OTHER)
        })
    })

    describe('default namespace and added namespaces', () => {
        const SHAPES = `ex:A a sh:NodeShape ; sh:name "A" ; ${nameProperty} . ex:B a sh:NodeShape ; sh:name "B" ; ${nameProperty} .`
        const openForm = () => render(SHAPES)
        const addNamespace = async (form: AnyForm, prefix: string, iri: string) => {
            form.shadowRoot!.querySelector<HTMLElement>('.add-namespace-toggle')!.click()
            form.shadowRoot!.querySelector<HTMLInputElement>('.namespace-prefix')!.value = prefix
            form.shadowRoot!.querySelector<HTMLInputElement>('.namespace-iri')!.value = iri
            form.shadowRoot!.querySelector<HTMLElement>('.add-namespace-confirm')!.click()
            await sleep(30)
        }

        it('starts from data-values-namespace', async () => {
            const form = await openForm()
            expect(form.shadowRoot!.querySelector<HTMLSelectElement>('.default-namespace')!.value).toBe(`${EX}data/`)
        })

        it('adds a namespace, makes it the default for new nodes and writes its prefix in the Turtle', async () => {
            const form = await openForm()
            await addNamespace(form, 'maps', 'http://maps.example.org/')

            expect(form.config.knownNamespaces()).toContainEqual({ prefix: 'maps', namespace: 'http://maps.example.org/' })
            expect(form.shadowRoot!.querySelector<HTMLSelectElement>('.default-namespace')!.value).toBe('http://maps.example.org/')

            const draft = await selectRootShape(form, 'A')
            expect(draft.nodeId.value.startsWith('http://maps.example.org/')).toBe(true)
            await setEditorValue(draft, `${EX}name`, 'first')
            await commitActiveRoot(form)
            const turtle = form.serialize()
            expect(turtle).toContain('@prefix maps: <http://maps.example.org/>')
            expect(turtle).toContain('maps:a-1')
        })

        it('rebuilds the empty drafts so that they use the new default namespace', async () => {
            const form = await openForm()
            await addNamespace(form, 'maps', 'http://maps.example.org/')
            const draftB = await selectRootShape(form, 'B')
            expect(draftB.nodeId.value.startsWith('http://maps.example.org/')).toBe(true)
        })

        it('refuses a duplicate prefix, a bad prefix and a relative IRI, and adds nothing', async () => {
            const form = await openForm()
            const before = form.config.knownNamespaces().length
            for (const [prefix, iri] of [['ex', 'http://elsewhere.org/'], ['1bad', 'http://elsewhere.org/'], ['fine', 'not/an/iri']]) {
                await addNamespace(form, prefix, iri)
                expect(form.shadowRoot!.querySelector('.namespace-error')!.textContent).not.toBe('')
                expect(form.config.knownNamespaces().length).toBe(before)
            }
        })

        it('offers no namespace bar in view mode', async () => {
            const form = await render(SHAPES, { 'data-view': '', 'data-values': `${PREFIXES} ex:x a ex:A .` })
            // the list is there, the bar that changes how new nodes are named is not
            expect(form.shadowRoot!.querySelector('.instance-list')).not.toBeNull()
            expect(form.shadowRoot!.querySelector('.namespace-bar')).toBeNull()
        })
    })

    describe('a node named by sh:targetNode', () => {
        const SHAPES = `ex:P a sh:NodeShape ; sh:name "Person" ; sh:targetNode ex:alice ; ${nameProperty} . ex:O a sh:NodeShape ; sh:name "Org" ; ${nameProperty} .`
        const both = { 'data-shape-subject': `${EX}P ${EX}O` }

        it('is created with its fixed IRI, locked, once', async () => {
            const form = await render(SHAPES, both)
            const group = [...form.shadowRoot!.querySelectorAll('.instance-group')].find(candidate => candidate.querySelector('h3')!.textContent === 'Person')!
            expect(group.querySelector('.new-instance-button')).toBeNull()
            const create = group.querySelector<HTMLElement>('.create-target-node-button')!
            expect(create.textContent).toContain('ex:alice')

            create.click()
            await sleep(50)
            expect(root(form).nodeId.value).toBe(`${EX}alice`)
            expect(form.shadowRoot!.querySelector('.node-id-editor')).toBeNull()
            expect(form.shadowRoot!.querySelector('.node-id-blank')).toBeNull()
            expect(form.shadowRoot!.querySelector('.node-id-fixed')!.textContent).toContain('sh:targetNode')

            await setEditorValue(root(form), `${EX}name`, 'Alice')
            await commitActiveRoot(form)

            expect(form.toRDF().getQuads(namedNode(`${EX}alice`), namedNode(`${EX}name`), null, null).length).toBe(1)
            const again = form.shadowRoot!.querySelector<HTMLElement>('.create-target-node-button')!
            expect(again.hasAttribute('disabled')).toBe(true)
            expect([...form.shadowRoot!.querySelectorAll('.instance-label')].map(label => label.textContent)).toContain('alice')
        })

        it('lists an existing node as the instance and does not offer to create it again', async () => {
            const form = await render(SHAPES, { ...both, 'data-values': `${PREFIXES} ex:alice ex:name "Alice" .` })
            expect([...form.shadowRoot!.querySelectorAll('.instance-label')].map(label => label.textContent)).toContain('alice')
            expect(form.shadowRoot!.querySelector('.create-target-node-button')!.hasAttribute('disabled')).toBe(true)
        })

        it('is not offered unless the host lists the shape in data-shape-subject', async () => {
            const form = await render(SHAPES)
            expect(form.shadowRoot!.querySelector('.create-target-node-button')).toBeNull()
            expect(form.shadowRoot!.querySelectorAll('.new-instance-button').length).toBe(2)
        })
    })

    describe('type chip', () => {
        it('lists the rdf:type classes the node will get, composed shapes included', async () => {
            const form = await render(`
                ex:Base a sh:NodeShape ; sh:targetClass ex:U .
                ex:S a sh:NodeShape ; sh:targetClass ex:T ; sh:and ( ex:Base ) ; ${nameProperty} .`, { 'data-shape-subject': `${EX}S` })
            expect(form.shadowRoot!.querySelector('.type-chip')!.textContent).toBe('rdf:type ex:T, ex:U')
        })

        it('says so when the node gets no rdf:type', async () => {
            const form = await render(`ex:S a sh:NodeShape ; ${nameProperty} .`, { 'data-shape-subject': `${EX}S` })
            expect(form.shadowRoot!.querySelector('.type-chip')!.textContent).toBe('no rdf:type')
        })
    })
})
