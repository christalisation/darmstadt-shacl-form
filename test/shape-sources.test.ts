// @vitest-environment happy-dom

// data-show-shape-sources: under each node and field, where it comes from in the shapes graph.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { defineShaclForm, renderForm, restoreDom } from './support/dom-form'

const EX = 'http://example.org/'

const SHAPES = `
    @prefix ex: <${EX}> .
    @prefix sh: <http://www.w3.org/ns/shacl#> .
    @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
    ex:A a sh:NodeShape ; sh:targetClass ex:T ; sh:and ( ex:B ) ; sh:property ex:A-own .
    ex:A-own sh:path ex:own ; sh:datatype xsd:string .
    ex:B a sh:NodeShape ; sh:property ex:B-inherited .
    ex:B-inherited sh:path ex:inherited ; sh:datatype xsd:string .
`

describe('data-show-shape-sources', () => {
    beforeAll(defineShaclForm)
    afterAll(restoreDom)
    afterEach(() => { document.body.replaceChildren() })

    const captions = (form: HTMLElement) => [...form.shadowRoot!.querySelectorAll('.shape-source')].map(caption => caption.textContent)

    it('names the shape of a node and the shapes composed into it', async () => {
        const form = await renderForm({ 'data-shapes': SHAPES, 'data-shape-subject': `${EX}A`, 'data-show-shape-sources': '' })
        expect(captions(form)).toContain('shape: A + B')
    })

    it('gives the chain of shapes through which a field reached the node', async () => {
        const form = await renderForm({ 'data-shapes': SHAPES, 'data-shape-subject': `${EX}A`, 'data-show-shape-sources': '' })
        expect(captions(form)).toContain('from A · A-own, path own')
        expect(captions(form)).toContain('from A › B · B-inherited, path inherited')
    })

    it('shows nothing unless asked to', async () => {
        const form = await renderForm({ 'data-shapes': SHAPES, 'data-shape-subject': `${EX}A` })
        expect(captions(form)).toEqual([])
    })
})
