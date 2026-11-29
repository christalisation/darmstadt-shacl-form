// @vitest-environment happy-dom

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { DataFactory, Parser, Store } from 'n3'
import { defineShaclForm, restoreDom, waitUntilLoaded } from './support/dom-form'
import { isomorphic } from 'rdf-isomorphic'

/**
 * Characterisation of how a loaded value picks its branch of a property-level
 * or node-level sh:or / sh:xone, and of the presentation extensions that a
 * shape can carry (dash:singleLine, dash:readonly, oa:styleClass, owl:imports,
 * sh:group). Written before the raw-quad fallbacks were removed (refactoring
 * step 4): the behaviour must not change when branch matching moves onto the
 * compiled form model.
 */

const EX = 'http://example.org/'

const PREFIXES = `
    @prefix ex: <${EX}> .
    @prefix sh: <http://www.w3.org/ns/shacl#> .
    @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
    @prefix dash: <http://datashapes.org/dash#> .
    @prefix oa: <http://www.w3.org/ns/oa#> .
    @prefix owl: <http://www.w3.org/2002/07/owl#> .
`

type TestForm = HTMLElement & { toRDF: () => Store }

async function renderLoaded(shapes: string, values: string, subject: string): Promise<TestForm> {
    const form = document.createElement('shacl-form') as TestForm
    form.setAttribute('data-shapes', `${PREFIXES}${shapes}`)
    form.setAttribute('data-values', `${PREFIXES}${values}`)
    form.setAttribute('data-values-subject', subject)
    document.body.appendChild(form)
    await waitUntilLoaded(form)
    return form
}

function expectRoundTrip(form: TestForm, values: string) {
    const actual = form.toRDF().getQuads(null, null, null, null)
    const expected = new Parser().parse(`${PREFIXES}${values}`)
    expect(isomorphic(actual, expected), `actual triples: ${actual.map(q => `${q.subject.value} ${q.predicate.value} ${q.object.value}`).join(' | ')}`).toBe(true)
}

describe('branch of a property-level sh:or chosen from a loaded value', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren() })

    it('by the datatype of a literal', async () => {
        const shapes = `
            ex:ThingShape a sh:NodeShape ; sh:targetClass ex:Thing ;
                sh:property [ sh:path ex:size ; sh:or ( [ sh:datatype xsd:string ] [ sh:datatype xsd:integer ] ) ] .`
        const values = `ex:t a ex:Thing ; ex:size 5 .`
        const form = await renderLoaded(shapes, values, `${EX}t`)

        const editors = [...form.shadowRoot!.querySelectorAll<HTMLElement>('.property-instance .editor')]
        expect(editors).toHaveLength(1)
        expect((editors[0] as HTMLElement & { type?: string }).type ?? editors[0].getAttribute('type')).toBe('number')
        expectRoundTrip(form, values)
    })

    it('by the target class of a sh:node branch', async () => {
        const shapes = `
            ex:CarShape a sh:NodeShape ; sh:targetClass ex:Car ; sh:property [ sh:path ex:plate ; sh:datatype xsd:string ] .
            ex:BikeShape a sh:NodeShape ; sh:targetClass ex:Bike ; sh:property [ sh:path ex:frame ; sh:datatype xsd:string ] .
            ex:OwnerShape a sh:NodeShape ; sh:targetClass ex:Owner ;
                sh:property [ sh:path ex:owns ; sh:or ( [ sh:node ex:CarShape ] [ sh:node ex:BikeShape ] ) ] .`
        const values = `ex:o a ex:Owner ; ex:owns ex:b . ex:b a ex:Bike ; ex:frame "F1" .`
        const form = await renderLoaded(shapes, values, `${EX}o`)

        const paths = [...form.shadowRoot!.querySelectorAll<HTMLElement>('.property-instance')].map(elem => elem.dataset.path)
        expect(paths).toContain(`${EX}frame`)
        expect(paths).not.toContain(`${EX}plate`)
        expectRoundTrip(form, values)
    })

    it('by sh:class', async () => {
        const shapes = `
            ex:OwnerShape a sh:NodeShape ; sh:targetClass ex:Owner ;
                sh:property [ sh:path ex:owns ; sh:or ( [ sh:class ex:Car ] [ sh:class ex:Bike ] ) ] .`
        const values = `ex:o a ex:Owner ; ex:owns ex:b . ex:b a ex:Bike .`
        const form = await renderLoaded(shapes, values, `${EX}o`)

        expect(form.shadowRoot!.querySelector('.shacl-or-constraint:not(.validation-only)')).toBeNull()
        expectRoundTrip(form, values)
    })

    it('by sh:nodeKind sh:IRI for an untyped value', async () => {
        const shapes = `
            ex:OwnerShape a sh:NodeShape ; sh:targetClass ex:Owner ;
                sh:property [ sh:path ex:link ; sh:or ( [ sh:datatype xsd:string ] [ sh:nodeKind sh:IRI ] ) ] .`
        const values = `ex:o a ex:Owner ; ex:link ex:target .`
        const form = await renderLoaded(shapes, values, `${EX}o`)

        expectRoundTrip(form, values)
    })
})

describe('branch of a node-level sh:or chosen from loaded data', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren() })

    it('shows the branch whose properties the node already has', async () => {
        const shapes = `
            ex:Rect a sh:NodeShape ; sh:targetClass ex:Rect ;
                sh:or ( [ sh:property [ sh:path ex:area ; sh:datatype xsd:integer ] ]
                        [ sh:property [ sh:path ex:height ; sh:datatype xsd:integer ] ; sh:property [ sh:path ex:width ; sh:datatype xsd:integer ] ] ) .`
        const values = `ex:r a ex:Rect ; ex:height 2 ; ex:width 3 .`
        const form = await renderLoaded(shapes, values, `${EX}r`)

        const paths = [...form.shadowRoot!.querySelectorAll<HTMLElement>('.property-instance')].map(elem => elem.dataset.path)
        expect(paths).toContain(`${EX}height`)
        expect(paths).toContain(`${EX}width`)
        expect(paths).not.toContain(`${EX}area`)
        expectRoundTrip(form, values)
    })
})

describe('branches of a node-level sh:or pre-checked from loaded data', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren() })

    const rectangle = `
        ex:Rect a sh:NodeShape ; sh:targetClass ex:Rect ;
            sh:or ( [ sh:property [ sh:path ex:area ; sh:datatype xsd:integer ; sh:minCount 1 ] ]
                    [ sh:property [ sh:path ex:height ; sh:datatype xsd:integer ; sh:minCount 1 ] ;
                      sh:property [ sh:path ex:width ; sh:datatype xsd:integer ; sh:minCount 1 ] ] ) .`

    const boxes = (form: TestForm) => [...form.shadowRoot!.querySelectorAll<HTMLInputElement>('.shacl-or-constraint input[type=checkbox]')]
    const paths = (form: TestForm) => [...form.shadowRoot!.querySelectorAll<HTMLElement>('.property-instance')].map(elem => elem.dataset.path)

    it('checks every branch the node has data for, and round-trips the data', async () => {
        const values = `ex:r a ex:Rect ; ex:area 6 ; ex:height 2 ; ex:width 3 .`
        const form = await renderLoaded(rectangle, values, `${EX}r`)

        expect(boxes(form).map(box => box.checked)).toEqual([true, true])
        expect(paths(form).sort()).toEqual([`${EX}area`, `${EX}height`, `${EX}width`])
        expectRoundTrip(form, values)
    })

    it('checks only the branch with data and leaves the other one available', async () => {
        const values = `ex:r a ex:Rect ; ex:area 6 .`
        const form = await renderLoaded(rectangle, values, `${EX}r`)

        expect(boxes(form).map(box => box.checked)).toEqual([true, false])
        expect(paths(form)).toEqual([`${EX}area`])
        expectRoundTrip(form, values)
    })

    it('pre-checks a half-filled branch (the test is "has data", not "is satisfied")', async () => {
        const values = `ex:r a ex:Rect ; ex:height 2 .`
        const form = await renderLoaded(rectangle, values, `${EX}r`)

        // the branch is not satisfied (width is required) but it is shown, with its empty required field
        expect(boxes(form).map(box => box.checked)).toEqual([false, true])
        expect(paths(form).sort()).toEqual([`${EX}height`, `${EX}width`])
        expectRoundTrip(form, values)
    })

    it('shows no checkbox when a branch has no property to author, and keeps the matching branch as before', async () => {
        const shapes = `
            ex:Rect a sh:NodeShape ; sh:targetClass ex:Rect ;
                sh:or ( [ sh:property [ sh:path ex:area ; sh:datatype xsd:integer ] ]
                        [ sh:nodeKind sh:BlankNodeOrIRI ] ) .`
        const values = `ex:r a ex:Rect ; ex:area 6 .`
        const form = await renderLoaded(shapes, values, `${EX}r`)

        expect(boxes(form)).toHaveLength(0)
        expect(paths(form)).toEqual([`${EX}area`])
        expectRoundTrip(form, values)
    })

    describe('two branches sharing a property path (same-path shapes are not merged)', () => {
        const shared = `
            ex:Rect a sh:NodeShape ; sh:targetClass ex:Rect ;
                sh:or ( [ sh:property [ sh:path ex:size ; sh:datatype xsd:integer ] ; sh:property [ sh:path ex:a ; sh:datatype xsd:integer ] ]
                        [ sh:property [ sh:path ex:size ; sh:datatype xsd:integer ] ; sh:property [ sh:path ex:b ; sh:datatype xsd:integer ] ] ) .`
        const values = `ex:r a ex:Rect ; ex:size 5 ; ex:a 1 ; ex:b 2 .`

        const sizeEditors = (form: TestForm) => [...form.shadowRoot!.querySelectorAll<HTMLElement>('.shacl-or-content')]
            .map(content => content.querySelector<HTMLElement & { value: string }>(".property-instance[data-path='http://example.org/size'] .editor")!)

        it('binds the loaded value in both editors and exports it once while neither is edited', async () => {
            const form = await renderLoaded(shared, values, `${EX}r`)

            expect(sizeEditors(form)).toHaveLength(2)
            expect(sizeEditors(form).map(editor => editor.value)).toEqual(['5', '5'])
            expectRoundTrip(form, values)
        })

        it('exports both the old and the new value when only one of the two editors is edited', async () => {
            const form = await renderLoaded(shared, values, `${EX}r`)
            const [first] = sizeEditors(form)
            first.value = '7'
            first.dispatchEvent(new Event('change', { bubbles: true }))

            const sizes = form.toRDF().getQuads(null, DataFactory.namedNode(`${EX}size`), null, null).map(quad => quad.object.value).sort()
            // current behaviour, documented as a limitation (DD-002, L7): diverging values do not collapse
            expect(sizes).toEqual(['5', '7'])
        })
    })
})

describe('presentation extensions of a property shape', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren() })

    it('carries dash:singleLine, dash:readonly and oa:styleClass to the field', async () => {
        const shapes = `
            ex:ThingShape a sh:NodeShape ; sh:targetClass ex:Thing ;
                sh:property [ sh:path ex:code ; sh:datatype xsd:string ; dash:readonly true ; oa:styleClass "code-field" ] ;
                sh:property [ sh:path ex:note ; sh:datatype xsd:string ; dash:singleLine false ] .`
        const values = `ex:t a ex:Thing ; ex:code "A" ; ex:note "line one" .`
        const form = await renderLoaded(shapes, values, `${EX}t`)
        const root = form.shadowRoot!

        const codeProperty = [...root.querySelectorAll<HTMLElement>('shacl-property')].find(elem => elem.querySelector('.property-instance')?.getAttribute('data-path') === `${EX}code`)
        expect(codeProperty?.classList.contains('code-field')).toBe(true)
        const codeEditor = codeProperty!.querySelector<HTMLElement>('.editor')!
        expect(codeEditor.hasAttribute('disabled') || codeEditor.hasAttribute('readonly')).toBe(true)

        const noteEditor = [...root.querySelectorAll<HTMLElement>('.property-instance')].find(elem => elem.dataset.path === `${EX}note`)!.querySelector('.editor')!
        expect(noteEditor.tagName.toLowerCase()).toMatch(/textarea|rokit/)
    })
})

describe('property groups', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren() })

    it('puts a grouped property inside its group element', async () => {
        const shapes = `
            ex:Main a sh:PropertyGroup ; sh:order 1 ; <http://www.w3.org/2000/01/rdf-schema#label> "Main" .
            ex:ThingShape a sh:NodeShape ; sh:targetClass ex:Thing ;
                sh:property [ sh:path ex:code ; sh:datatype xsd:string ; sh:group ex:Main ] .`
        const values = `ex:t a ex:Thing ; ex:code "A" .`
        const form = await renderLoaded(shapes, values, `${EX}t`)

        expect(form.shadowRoot!.querySelector(`.shacl-group[data-subject='${EX}Main'] shacl-property`)).not.toBeNull()
    })
})
