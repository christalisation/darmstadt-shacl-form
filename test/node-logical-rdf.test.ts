// @vitest-environment happy-dom

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { DataFactory } from 'n3'
import { defineShaclForm, restoreDom, waitUntilLoaded } from './support/dom-form'

const EX = 'http://example.org/'

function rectangleShape(logicalPredicate: 'or' | 'xone'): string {
    return `
        @prefix ex: <${EX}> .
        @prefix sh: <http://www.w3.org/ns/shacl#> .
        @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

        # Based on W3C SHACL Core node/or-001. The xone variant exercises the
        # same node-level logical rendering path with exactly-one semantics.
        ex:Rectangle
            a sh:NodeShape ;
            sh:targetClass ex:Rectangle ;
            sh:${logicalPredicate} (
                [
                    sh:property [
                        sh:path ex:area ;
                        sh:datatype xsd:integer ;
                        sh:minCount 1 ;
                    ] ;
                ]
                [
                    sh:property [
                        sh:path ex:height ;
                        sh:datatype xsd:integer ;
                        sh:minCount 1 ;
                    ] ;
                    sh:property [
                        sh:path ex:width ;
                        sh:datatype xsd:integer ;
                        sh:minCount 1 ;
                    ] ;
                ]
            ) .
    `
}

async function renderRectangle(logicalPredicate: 'or' | 'xone') {
    const form = document.createElement('shacl-form') as HTMLElement & {
        toRDF: () => import('n3').Store,
        validate: (ignoreEmptyValues?: boolean) => Promise<{ conforms: boolean }>,
    }
    form.setAttribute('data-shapes', rectangleShape(logicalPredicate))
    form.setAttribute('data-shape-subject', `${EX}Rectangle`)
    form.setAttribute('data-values-namespace', `${EX}data/`)
    document.body.appendChild(form)

    await waitUntilLoaded(form)
    return form
}

function selectLogicalBranch(form: HTMLElement, branchIndex: number) {
    const select = form.shadowRoot!.querySelector('.shacl-or-constraint .editor') as HTMLElement & { value: string }
    expect(select).toBeTruthy()
    select.value = String(branchIndex)
    select.dispatchEvent(new Event('change', { bubbles: true }))
}

function setPropertyValue(form: HTMLElement, path: string, value: string) {
    const instance = [...form.shadowRoot!.querySelectorAll<HTMLElement>('.property-instance')]
        .find(elem => elem.dataset.path === path)
    expect(instance).toBeTruthy()

    const editor = instance!.querySelector('.editor') as HTMLElement & { value: string }
    expect(editor).toBeTruthy()
    editor.value = value
    editor.dispatchEvent(new Event('change', { bubbles: true }))
}

async function expectConformingTriple(form: Awaited<ReturnType<typeof renderRectangle>>, path: string) {
    const graph = form.toRDF()
    expect(graph.getQuads(null, DataFactory.namedNode(path), null, null)).toHaveLength(1)

    const report = await form.validate(false)
    expect(report.conforms).toBe(true)
}

describe('node-level sh:xone alternatives RDF output', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)

    afterEach(() => {
        document.body.replaceChildren()
    })

    // sh:xone: exactly one branch, authored with a single choice (a select)
    for (const logicalPredicate of ['xone'] as const) {
        it(`serializes and validates the selected area branch for sh:${logicalPredicate}`, async () => {
            const form = await renderRectangle(logicalPredicate)

            selectLogicalBranch(form, 0)
            setPropertyValue(form, `${EX}area`, '6')

            await expectConformingTriple(form, `${EX}area`)
            expect(form.toRDF().getQuads(null, DataFactory.namedNode(`${EX}height`), null, null)).toHaveLength(0)
            expect(form.toRDF().getQuads(null, DataFactory.namedNode(`${EX}width`), null, null)).toHaveLength(0)
        })

        it(`serializes and validates the selected height and width branch for sh:${logicalPredicate}`, async () => {
            const form = await renderRectangle(logicalPredicate)

            selectLogicalBranch(form, 1)
            setPropertyValue(form, `${EX}height`, '2')
            setPropertyValue(form, `${EX}width`, '3')

            await expectConformingTriple(form, `${EX}height`)
            expect(form.toRDF().getQuads(null, DataFactory.namedNode(`${EX}width`), null, null)).toHaveLength(1)
            expect(form.toRDF().getQuads(null, DataFactory.namedNode(`${EX}area`), null, null)).toHaveLength(0)
        })
    }
})


describe('node-level sh:xone keeps a single choice', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren() })

    it('offers a select and no checkbox', async () => {
        const form = await renderRectangle('xone')
        expect(form.shadowRoot!.querySelector('.shacl-or-constraint select')).toBeTruthy()
        expect(form.shadowRoot!.querySelector('.shacl-or-constraint input[type=checkbox]')).toBeNull()
    })
})

// ---- node-level sh:or: one checkbox per branch, any number of branches may be enabled ----

const predicate = (name: string) => DataFactory.namedNode(`${EX}${name}`)

function checkboxes(form: HTMLElement): HTMLInputElement[] {
    return [...form.shadowRoot!.querySelectorAll<HTMLInputElement>('.shacl-or-constraint input[type=checkbox]')]
}

function toggleBranch(form: HTMLElement, branchIndex: number, checked: boolean) {
    const box = checkboxes(form)[branchIndex]
    expect(box, `checkbox ${branchIndex}`).toBeTruthy()
    box.checked = checked
    box.dispatchEvent(new Event('change', { bubbles: true }))
}

function exported(form: Awaited<ReturnType<typeof renderRectangle>>, name: string) {
    return form.toRDF().getQuads(null, predicate(name), null, null)
}

describe('node-level sh:or authored with checkboxes', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren() })

    it('groups one checkbox per branch in a fieldset with a legend, without the editor class', async () => {
        const form = await renderRectangle('or')
        const wrapper = form.shadowRoot!.querySelector('.shacl-or-constraint')!
        expect(wrapper.querySelector('select')).toBeNull()
        expect(wrapper.querySelector('fieldset > legend')).toBeTruthy()
        expect(checkboxes(form)).toHaveLength(2)
        expect(checkboxes(form).every(box => !box.classList.contains('editor') && !box.checked)).toBe(true)
        // the branches show nothing until they are enabled
        expect(form.shadowRoot!.querySelectorAll('.property-instance')).toHaveLength(0)
    })

    // A node with no value at all is not exported and has no focus node, so nothing can be reported on it.
    // A value outside the branches (here ex:name) makes the node exist, and then sh:or is checked.
    async function renderNamed(branches: string) {
        const form = document.createElement('shacl-form') as Awaited<ReturnType<typeof renderRectangle>>
        form.setAttribute('data-shapes', `
            @prefix ex: <${EX}> .
            @prefix sh: <http://www.w3.org/ns/shacl#> .
            @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
            ex:Rectangle a sh:NodeShape ; sh:targetClass ex:Rectangle ;
                sh:property [ sh:path ex:name ; sh:datatype xsd:string ] ;
                sh:or ( ${branches} ) .`)
        form.setAttribute('data-shape-subject', `${EX}Rectangle`)
        document.body.appendChild(form)
        await waitUntilLoaded(form)
        setPropertyValue(form, `${EX}name`, 'a rectangle')
        return form
    }

    it('exports nothing of the branches when none is enabled, and the node does not conform when they require values', async () => {
        const form = await renderNamed(`[ sh:property [ sh:path ex:area ; sh:datatype xsd:integer ; sh:minCount 1 ] ]
                                        [ sh:property [ sh:path ex:height ; sh:datatype xsd:integer ; sh:minCount 1 ] ]`)
        expect(checkboxes(form)).toHaveLength(2)
        expect(exported(form, 'name')).toHaveLength(1)
        expect(exported(form, 'area')).toHaveLength(0)
        expect(exported(form, 'height')).toHaveLength(0)
        expect((await form.validate(false)).conforms).toBe(false)
    })

    it('may conform with no branch enabled when the branches have only optional properties', async () => {
        const form = await renderNamed(`[ sh:property [ sh:path ex:area ; sh:datatype xsd:integer ] ]
                                        [ sh:property [ sh:path ex:height ; sh:datatype xsd:integer ] ]`)
        expect(checkboxes(form)).toHaveLength(2)
        expect(checkboxes(form).every(box => !box.checked)).toBe(true)
        expect(exported(form, 'area')).toHaveLength(0)
        expect((await form.validate(false)).conforms).toBe(true)
    })

    it('serialises and validates the area branch alone', async () => {
        const form = await renderRectangle('or')
        toggleBranch(form, 0, true)
        setPropertyValue(form, `${EX}area`, '6')

        await expectConformingTriple(form, `${EX}area`)
        expect(exported(form, 'height')).toHaveLength(0)
        expect(exported(form, 'width')).toHaveLength(0)
    })

    it('serialises and validates the height and width branch alone', async () => {
        const form = await renderRectangle('or')
        toggleBranch(form, 1, true)
        setPropertyValue(form, `${EX}height`, '2')
        setPropertyValue(form, `${EX}width`, '3')

        await expectConformingTriple(form, `${EX}height`)
        expect(exported(form, 'width')).toHaveLength(1)
        expect(exported(form, 'area')).toHaveLength(0)
    })

    it('serialises and validates several enabled branches at once (what a single choice cannot produce)', async () => {
        const form = await renderRectangle('or')
        toggleBranch(form, 0, true)
        toggleBranch(form, 1, true)
        setPropertyValue(form, `${EX}area`, '6')
        setPropertyValue(form, `${EX}height`, '2')
        setPropertyValue(form, `${EX}width`, '3')

        for (const name of ['area', 'height', 'width']) {
            expect(exported(form, name)).toHaveLength(1)
        }
        expect((await form.validate(false)).conforms).toBe(true)
    })

    it('drops the triples of a branch when it is disabled again', async () => {
        const form = await renderRectangle('or')
        toggleBranch(form, 0, true)
        toggleBranch(form, 1, true)
        setPropertyValue(form, `${EX}area`, '6')
        setPropertyValue(form, `${EX}height`, '2')
        setPropertyValue(form, `${EX}width`, '3')

        toggleBranch(form, 1, false)

        expect(exported(form, 'area')).toHaveLength(1)
        expect(exported(form, 'height')).toHaveLength(0)
        expect(exported(form, 'width')).toHaveLength(0)
        const remaining = [...form.shadowRoot!.querySelectorAll<HTMLElement>('.property-instance')].map(elem => elem.dataset.path)
        expect(remaining).toEqual([`${EX}area`])
    })
})
