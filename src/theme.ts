import { BlankNode, Literal, NamedNode } from 'n3'
import { Term } from '@rdfjs/types'
import { PREFIX_XSD, PREFIX_RDF } from './shacl/namespace'
import { createInputListEntries, findInstancesOf, findLabel, isURL } from './util'
import { ShaclPropertyTemplate } from './dom-form/property-template'
import css from './styles.css?raw'

export type Editor = HTMLElement & {
    value: string, type?: string, shaclDatatype?: NamedNode<string>, binaryData?: string, checked?: boolean, disabled?: boolean,
    /** Exact RDF node this editor refers to. Set on reference editors so that node identity (IRI or blank node) is serialised unchanged. */
    referencedNode?: NamedNode | BlankNode,
}
export type InputListEntry = { value: Term | string, label?: string, children?: InputListEntry[] }

export interface InstanceListGroup {
    /** Identifier of the root shape the group creates instances of. */
    shapeId: string
    label: string
    /** A new, unsaved instance of this shape is waiting in the form. */
    draftInProgress: boolean
    instances: { id: string, label: string, references: number }[]
    /** Nodes the shape names with sh:targetNode: each is created with its fixed IRI, once. */
    targetNodes?: { iri: string, label: string, exists: boolean }[]
}

export interface DeletePanelInfo {
    label: string
    /** Labels of the instances that point at the one being deleted. */
    referencedBy: string[]
    /** Nested nodes only this instance uses. */
    nestedCount: number
    /** `withNested` is true for "node and nested nodes". */
    onDelete: (withNested: boolean) => void
    onCancel: () => void
}

export interface NamespaceBarInfo {
    namespaces: { prefix: string, namespace: string }[]
    /** The current default namespace ('' for none). */
    current: string
    onSelect: (namespace: string) => void
    /** Returns an error message, or undefined when the namespace was added. */
    onAdd: (prefix: string, iri: string) => string | undefined
}

export interface InstanceListHandlers {
    onNew: (group: number) => void
    onCreateTargetNode: (group: number, targetNode: number) => void
    onEdit: (group: number, instance: number) => void
    onDelete: (group: number, instance: number) => void
}

export abstract class Theme {
    stylesheet: CSSStyleSheet

    constructor(styles?: string) {
        let aggregatedStyles = css
        if (styles) {
            aggregatedStyles += '\n' + styles
        }
        this.stylesheet = new CSSStyleSheet()
        this.stylesheet.replaceSync(aggregatedStyles)
    }

    apply(_: HTMLFormElement) {
        // NOP
    }

    createViewer(label: string, value: Term, template: ShaclPropertyTemplate): HTMLElement {
        const viewer = document.createElement('div')
        const labelElem = document.createElement('label')
        labelElem.innerHTML = label + ':'
        if (template.description) {
            labelElem.setAttribute('title', template.description.value)
        }
        viewer.appendChild(labelElem)
        let name = value.value
        let lang: HTMLElement | null = null
        if (value instanceof NamedNode) {
            const quads = template.config.lookup.getQuads(name, null, null, null)
            if (quads.length) {
                const s = findLabel(quads, template.config.languages)
                if (s) {
                    name = s
                }
            }
        } else if (value instanceof Literal) {
            if (value.language) {
                lang = document.createElement('span')
                lang.classList.add('lang')
                lang.innerText = `@${value.language}`
            } else if (value.datatype.value === `${PREFIX_XSD}date`) {
                name = new Date(Date.parse(value.value)).toDateString()
            } else if (value.datatype.value === `${PREFIX_XSD}dateTime`) {
                name = new Date(Date.parse(value.value)).toLocaleString()
            }
        }
        let valueElem: HTMLElement
        if (isURL(value.value)) {
            valueElem = document.createElement('a')
            valueElem.setAttribute('href', value.value)
        } else {
            valueElem = document.createElement('div')
        }
        valueElem.classList.add('d-flex')
        valueElem.innerText = name
        if (lang) {
            valueElem.appendChild(lang)
        }
        viewer.appendChild(valueElem)
        return viewer
    }
    
    /**
     * Inline confirmation shown under an instance of the list before it is deleted.
     * With nested nodes only it uses, two deletions are offered: the node alone (the
     * nested nodes stay in the graph, unlinked) or the node and those nested nodes.
     */
    createDeletePanel(info: DeletePanelInfo): HTMLElement {
        const panel = document.createElement('div')
        panel.classList.add('delete-panel')

        const title = document.createElement('div')
        title.classList.add('delete-panel-title')
        title.innerText = `Delete ${info.label}?`
        panel.appendChild(title)

        const notes: string[] = []
        if (info.referencedBy.length) {
            notes.push(`It is referenced by ${info.referencedBy.join(', ')}. Those links will be removed.`)
        }
        if (info.nestedCount > 0) {
            notes.push(`It contains ${info.nestedCount} nested node${info.nestedCount > 1 ? 's' : ''} that nothing else uses. "Delete node only" keeps ${info.nestedCount > 1 ? 'them' : 'it'} in the graph, unlinked.`)
        }
        for (const note of notes) {
            const line = document.createElement('div')
            line.classList.add('delete-panel-note')
            line.innerText = note
            panel.appendChild(line)
        }

        const actions = document.createElement('div')
        actions.classList.add('delete-panel-actions')
        const button = (label: string, primary: boolean, className: string, action: () => void) => {
            const element = this.createButton(label, primary)
            element.classList.add(className)
            element.addEventListener('click', event => { event.preventDefault(); action() })
            actions.appendChild(element)
        }
        if (info.nestedCount > 0) {
            button('Delete node only', false, 'delete-confirm-node', () => info.onDelete(false))
            button(`Delete node and ${info.nestedCount} nested node${info.nestedCount > 1 ? 's' : ''}`, true, 'delete-confirm-all', () => info.onDelete(true))
        } else {
            button('Delete', true, 'delete-confirm-node', () => info.onDelete(false))
        }
        button('Cancel', false, 'delete-cancel', info.onCancel)
        panel.appendChild(actions)
        return panel
    }

    /** The namespace new nodes are created under, with a way to add a namespace. */
    createNamespaceBar(info: NamespaceBarInfo): HTMLElement {
        const bar = document.createElement('div')
        bar.classList.add('namespace-bar')

        const label = document.createElement('label')
        label.classList.add('namespace-label')
        label.innerText = 'Default namespace'
        bar.appendChild(label)

        const select = document.createElement('select')
        select.classList.add('default-namespace')
        select.setAttribute('aria-label', 'Default namespace of new nodes')
        // a namespace no prefix names (e.g. the one given by data-values-namespace) is shown as its IRI
        const entries = [{ prefix: '', namespace: '' }, ...info.namespaces]
        if (!entries.some(entry => entry.namespace === info.current)) {
            entries.push({ prefix: '', namespace: info.current })
        }
        for (const entry of entries) {
            const option = document.createElement('option')
            option.value = entry.namespace
            option.innerText = !entry.namespace ? 'none (blank nodes)' : entry.prefix ? `${entry.prefix}: ${entry.namespace}` : entry.namespace
            select.appendChild(option)
        }
        select.value = info.current
        select.addEventListener('change', () => info.onSelect(select.value))
        bar.appendChild(select)

        const row = document.createElement('div')
        row.classList.add('namespace-add-row')
        row.hidden = true
        const prefix = document.createElement('input')
        prefix.classList.add('namespace-prefix')
        prefix.placeholder = 'prefix'
        prefix.setAttribute('aria-label', 'Prefix of the new namespace')
        const iri = document.createElement('input')
        iri.classList.add('namespace-iri')
        iri.placeholder = 'http://example.org/ns/'
        iri.setAttribute('aria-label', 'IRI of the new namespace')
        const error = document.createElement('span')
        error.classList.add('namespace-error')
        const confirm = this.createButton('Add', true)
        confirm.classList.add('add-namespace-confirm')
        confirm.addEventListener('click', event => {
            event.preventDefault()
            error.innerText = info.onAdd(prefix.value.trim(), iri.value.trim()) || ''
        })
        row.append(prefix, iri, confirm, error)

        const toggle = this.createButton('Add namespace', false)
        toggle.classList.add('add-namespace-toggle')
        toggle.addEventListener('click', event => { event.preventDefault(); row.hidden = !row.hidden })
        bar.append(toggle, row)
        return bar
    }

    abstract createListEditor(label: string, value: Term | null, required: boolean, listEntries: InputListEntry[], template?: ShaclPropertyTemplate): HTMLElement
    abstract createLangStringEditor(label: string, value: Term | null, required: boolean, template: ShaclPropertyTemplate): HTMLElement
    abstract createTextEditor(label: string, value: Term | null, required: boolean, template: ShaclPropertyTemplate): HTMLElement
    abstract createNumberEditor(label: string, value: Term | null, required: boolean, template: ShaclPropertyTemplate): HTMLElement
    abstract createDateEditor(label: string, value: Term | null, required: boolean, template: ShaclPropertyTemplate): HTMLElement
    abstract createBooleanEditor(label: string, value: Term | null, required: boolean, template: ShaclPropertyTemplate): HTMLElement
    abstract createFileEditor(label: string, value: Term | null, required: boolean, template: ShaclPropertyTemplate): HTMLElement
    abstract createButton(label: string, primary: boolean): HTMLElement
    abstract createBreadcrumb(items: {label: string, action: () => void}[], activeItemLabel: string): HTMLElement;

    /**
     * The list of instances the user can create, edit and delete, one section per
     * root shape. Buttons come from createButton, so every theme styles them its own way.
     */
    createInstanceList(groups: InstanceListGroup[], handlers: InstanceListHandlers): HTMLElement {
        const container = document.createElement('div')
        container.classList.add('instance-list')
        groups.forEach((group, groupIndex) => {
            const section = document.createElement('section')
            section.classList.add('instance-group')
            section.dataset.shape = group.shapeId

            const header = document.createElement('div')
            header.classList.add('instance-group-header')
            const title = document.createElement('h3')
            title.innerText = group.label
            header.appendChild(title)
            if (group.targetNodes?.length) {
                const buttons = document.createElement('div')
                buttons.classList.add('target-node-buttons')
                group.targetNodes.forEach((target, targetIndex) => {
                    const create = this.createButton(`＋ Create ${target.label}`, true)
                    create.classList.add('create-target-node-button')
                    create.title = target.exists ? `${target.iri} already exists` : `Create ${target.iri}`
                    if (target.exists) {
                        create.setAttribute('disabled', '')
                    }
                    create.addEventListener('click', event => { event.preventDefault(); handlers.onCreateTargetNode(groupIndex, targetIndex) })
                    buttons.appendChild(create)
                })
                header.appendChild(buttons)
            } else {
                const newButton = this.createButton(group.draftInProgress ? `Continue ${group.label}` : `＋ New ${group.label}`, true)
                newButton.classList.add('new-instance-button')
                newButton.addEventListener('click', event => { event.preventDefault(); handlers.onNew(groupIndex) })
                header.appendChild(newButton)
            }
            section.appendChild(header)

            const list = document.createElement('ul')
            list.classList.add('instance-items')
            group.instances.forEach((instance, instanceIndex) => {
                const item = document.createElement('li')
                item.classList.add('instance-item')
                item.dataset.nodeId = instance.id
                const name = document.createElement('span')
                name.classList.add('instance-label')
                name.innerText = instance.label
                name.title = instance.id
                item.appendChild(name)
                if (instance.references) {
                    const badge = document.createElement('span')
                    badge.classList.add('instance-references')
                    badge.innerText = `referenced by ${instance.references}`
                    item.appendChild(badge)
                }
                const edit = this.createButton('Edit', false)
                edit.classList.add('edit-instance-button')
                edit.addEventListener('click', event => { event.preventDefault(); handlers.onEdit(groupIndex, instanceIndex) })
                item.appendChild(edit)
                const remove = this.createButton('Delete', false)
                remove.classList.add('delete-instance-button')
                remove.addEventListener('click', event => { event.preventDefault(); handlers.onDelete(groupIndex, instanceIndex) })
                item.appendChild(remove)
                list.appendChild(item)
            })
            if (!group.instances.length) {
                const empty = document.createElement('li')
                empty.classList.add('instance-empty')
                empty.innerText = 'No instance yet.'
                list.appendChild(empty)
            }
            section.appendChild(list)
            container.appendChild(section)
        })
        return container
    }

}

export function fieldFactory(template: ShaclPropertyTemplate, value: Term | null, editable: boolean): HTMLElement {
    if (editable) {
        const required = template.minCount !== undefined && template.minCount > 0
        // if we have a class, find the instances and display them in a list
        if (template.class) {
            return template.config.theme.createListEditor(template.label, value, required, findInstancesOf(template.class, template), template)
        }

        // check if it is a list
        if (template.shaclInValues?.length) {
            const listEntries = createInputListEntries(template.shaclInValues, template.config.lookup, template.config.languages)
            return template.config.theme.createListEditor(template.label, value, required, listEntries, template)
        }

        if (template.shaclIn) {
            const list = template.config.lists[template.shaclIn]
            if (list?.length) {
                const listEntries = createInputListEntries(list, template.config.lookup, template.config.languages)
                return template.config.theme.createListEditor(template.label, value, required, listEntries, template)
            }
            else {
                console.error('list not found:', template.shaclIn, 'existing lists:', template.config.lists)
            }
        }

        // check if it is a langstring
        if  (template.datatype?.value === `${PREFIX_RDF}langString` || template.languageIn?.length) {
            return template.config.theme.createLangStringEditor(template.label, value, required, template)
        }

        switch (template.datatype?.value.replace(PREFIX_XSD, '')) {
            case 'integer':
            case 'float':
            case 'double':
            case 'decimal':
                return template.config.theme.createNumberEditor(template.label, value, required, template)
            case 'date':
            case 'dateTime':
                return template.config.theme.createDateEditor(template.label, value, required, template)
            case 'boolean':
                return template.config.theme.createBooleanEditor(template.label, value, required, template)
            case 'base64Binary':
                return template.config.theme.createFileEditor(template.label, value, required, template)
            }

        // nothing found (or datatype is 'string'), fallback to 'text'
        return template.config.theme.createTextEditor(template.label, value, required, template)
    } else {
        if (value) {
            return template.config.theme.createViewer(template.label, value, template)
        }
        const fallback = document.createElement('div')
        fallback.innerHTML = 'No value'
        return fallback
    }
}
