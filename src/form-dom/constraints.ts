import type { BlankNode, NamedNode } from 'n3'
import { Term } from '@rdfjs/types'
import { ShaclNode } from "./node"
import { ShaclProperty, createPropertyInstance } from "./property"
import { Config } from '../config'
import type { ShaclPropertyTemplate } from './property-template'
import { UNAVAILABLE_ALTERNATIVE_BRANCH_MESSAGE } from './ui-messages'
import { hasFormValueConstraints } from '../form-model/model'

type LogicalNodeOption =
    | { kind: 'nodeShape'; label: string; shape: Term }
    | { kind: 'propertyShape'; label: string; property: Term }

type LogicalPropertyOption =
    | { kind: 'template'; label: string; template: ShaclPropertyTemplate }
    | { kind: 'emptyNodeShape'; label: string }

export function createAlternativePathConstraint(property: ShaclProperty, value?: Term, linked = false): HTMLElement {
    const wrapper = document.createElement('div')
    wrapper.classList.add('alternative-path-constraint')
    wrapper.dataset.path = property.template.path

    const label = document.createElement('label')
    label.innerText = property.template.label
    if (property.template.description) {
        label.setAttribute('title', property.template.description.value)
    }
    if (property.template.minCount && property.template.minCount > 0) {
        label.classList.add('required')
    }
    wrapper.appendChild(label)

    const select = document.createElement('select')
    select.classList.add('editor')
    select.required = property.template.minCount !== undefined && property.template.minCount > 0

    const placeholder = document.createElement('option')
    placeholder.value = ''
    placeholder.innerText = 'Select path'
    select.appendChild(placeholder)

    for (let i = 0; i < (property.template.pathAlternatives?.length || 0); i++) {
        const path = property.template.pathAlternatives![i]
        const option = document.createElement('option')
        option.value = i.toString()
        option.innerText = property.template.getPathLabel(path)
        if (!property.template.createTemplateForAlternativePath(path)) {
            option.disabled = true
            option.title = UNAVAILABLE_ALTERNATIVE_BRANCH_MESSAGE
        }
        select.appendChild(option)
    }

    select.addEventListener('change', ev => {
        ev.stopPropagation()
        if (select.value === '') {
            return
        }

        const selectedPath = property.template.pathAlternatives![parseInt(select.value)]
        const effectiveTemplate = property.template.createTemplateForAlternativePath(selectedPath)
        if (!effectiveTemplate) {
            return
        }
        const instance = createPropertyInstance(effectiveTemplate, value, true, linked)
        wrapper.replaceWith(instance)
        instance.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }))
    })

    wrapper.appendChild(select)
    return wrapper
}

export function createShaclOrConstraint(options: Term[], context: ShaclNode | ShaclProperty | { template: ShaclPropertyTemplate }, config: Config): HTMLElement {
    // Only render a logical selector when every branch has meaningful
    // authoring content. Constraint-only logic remains validation-only.
    const wrapper = document.createElement('div')
    wrapper.classList.add('shacl-or-constraint', 'w-100', 'd-flex', 'flex-column') 
    wrapper.style.gap = '0.5rem'; 
    wrapper.style.marginBottom = '1rem';

    const nodeOptions: LogicalNodeOption[] = []
    const propertyOptions: LogicalPropertyOption[] = []
    
    const selectOptions: { label: string, value: string }[] = []

    if (context instanceof ShaclNode) {
        for (let i = 0; i < options.length; i++) {
            const option = createNodeLogicalOption(options[i], config)
            if (option) {
                nodeOptions.push(option)
                selectOptions.push({ label: option.label, value: String(nodeOptions.length - 1) })
            }
        }
    } else {
        for (let i = 0; i < options.length; i++) {
            const option = createPropertyLogicalOption(options[i], i, context.template, config)
            if (option) {
                propertyOptions.push(option)
                selectOptions.push({ label: option.label, value: String(propertyOptions.length - 1) })
            }
        }
    }

    const allBranchesRenderable = context instanceof ShaclNode
        ? nodeOptions.length === options.length
        : propertyOptions.length === options.length

    if (!selectOptions.length || !allBranchesRenderable) {
        return createValidationOnlyLogicalConstraint()
    }

    const selectContainer = document.createElement('div');
    selectContainer.classList.add('w-100'); 
    
    const select = document.createElement('select');
    select.classList.add('form-select', 'w-100', 'editor'); 

    const placeholder = document.createElement('option')
    placeholder.value = ''
    placeholder.innerText = 'Select alternative'
    select.appendChild(placeholder)
    
    for (const opt of selectOptions) {
        const optionElement = document.createElement('option');
        optionElement.value = opt.value;
        optionElement.innerText = opt.label;
        select.appendChild(optionElement);
    }

    selectContainer.appendChild(select);
    wrapper.appendChild(selectContainer);

    const contentContainer = document.createElement('div')
    contentContainer.classList.add('shacl-or-content', 'w-100', 'd-flex', 'flex-column')
    contentContainer.style.gap = '10px';
    wrapper.appendChild(contentContainer)

    const updateContent = () => {
        contentContainer.replaceChildren()
        
        const index = parseInt(select.value)
        if (isNaN(index)) return

        if (context instanceof ShaclNode) {
            const selectedOption = nodeOptions[index]
            if (selectedOption?.kind === 'nodeShape') {
                const formShape = config.formGenerator.getNodeShape(selectedOption.shape)
                for (const formProperty of formShape?.properties || []) {
                    const prop = new ShaclProperty(formProperty, context, config)
                    prop.style.display = 'block';
                    prop.classList.add('w-100');
                    contentContainer.appendChild(prop)
                }
            } else if (selectedOption?.kind === 'propertyShape') {
                const formProperty = config.formGenerator.getPropertyShape(selectedOption.property)
                if (formProperty) {
                    const prop = new ShaclProperty(formProperty, context, config)
                    prop.style.display = 'block';
                    prop.classList.add('w-100');
                    contentContainer.appendChild(prop)
                }
            }
        } else {
            const selectedOption = propertyOptions[index]
            if (selectedOption?.kind === 'template') {
                const instance = createPropertyInstance(selectedOption.template, undefined, true)
                instance.style.display = 'block';
                instance.classList.add('w-100');
                contentContainer.appendChild(instance)
            } else if (selectedOption?.kind === 'emptyNodeShape') {
                contentContainer.appendChild(createEmptyNodeShapeMessage())
            }
        }
    }

    select.addEventListener('change', (ev) => {
        ev.stopPropagation()
        updateContent()
    })

    return wrapper
}

/**
 * Node-level sh:or: one checkbox per branch, any number of branches may be enabled
 * (SHACL accepts a node that satisfies several). Enabling a branch shows its
 * properties; disabling it removes them and what was typed in them. With nothing
 * enabled nothing is exported; whether the node then conforms depends on the
 * branches (a branch with only optional properties is satisfied by an empty node).
 *
 * `checked` are the branches to enable at once, with the loaded values of
 * `valueSubject` bound into them (the caller finds them with
 * FormGenerator.matchNodeLogicalBranches). Branches enabled by the user start empty.
 * Two enabled branches that share a property path each get an editor for it:
 * same-path property shapes are not merged (decision D6).
 *
 * The checkboxes are plain HTML, not widgets of the theme (like the selector of
 * createShaclOrConstraint, used for sh:xone), and carry no `editor` class: they
 * are not values. Each enabled branch has its own `.shacl-or-content` container,
 * a child of the wrapper, which is where ShaclNode.toRDF looks for properties.
 * Returns undefined when a branch has nothing to author (every branch needs a
 * checkbox that shows something).
 */
export function createShaclOrCheckboxConstraint(options: Term[], context: ShaclNode, config: Config, valueSubject?: NamedNode | BlankNode, checked: Term[] = []): HTMLElement | undefined {
    const branches = options.map(option => createNodeLogicalOption(option, config))
    if (!branches.length || branches.some(branch => branch === undefined)) {
        // a branch has nothing to author: no checkboxes, the caller keeps the older behaviour
        return undefined
    }

    const wrapper = document.createElement('div')
    wrapper.classList.add('shacl-or-constraint', 'w-100', 'd-flex', 'flex-column')
    wrapper.style.gap = '0.5rem'
    wrapper.style.marginBottom = '1rem'

    const fieldset = document.createElement('fieldset')
    const legend = document.createElement('legend')
    legend.innerText = 'Alternatives (one or more)'
    fieldset.appendChild(legend)
    wrapper.appendChild(fieldset)

    // the content container of each enabled branch, by branch index
    const contents: (HTMLElement | undefined)[] = branches.map(() => undefined)

    const enable = (index: number, bindLoadedValues: boolean) => {
        const branch = branches[index]!
        const properties = branch.kind === 'nodeShape'
            ? config.formGenerator.getNodeShape(branch.shape)?.properties || []
            : [config.formGenerator.getPropertyShape(branch.property)].filter(property => property !== undefined)
        const content = document.createElement('div')
        content.classList.add('shacl-or-content', 'w-100', 'd-flex', 'flex-column')
        content.style.gap = '10px'
        for (const formProperty of properties) {
            const prop = new ShaclProperty(formProperty, context, config, bindLoadedValues ? valueSubject : undefined)
            prop.style.display = 'block'
            prop.classList.add('w-100')
            content.appendChild(prop)
        }
        // keep the order of the branches
        const next = contents.slice(index + 1).find(existing => existing !== undefined)
        wrapper.insertBefore(content, next || null)
        contents[index] = content
    }

    const disable = (index: number) => {
        contents[index]?.remove()
        contents[index] = undefined
    }

    branches.forEach((branch, index) => {
        const label = document.createElement('label')
        label.style.display = 'block'
        const box = document.createElement('input')
        box.type = 'checkbox'
        box.disabled = !config.editMode
        // a change reaches the form (revalidation) after the content below was updated
        box.addEventListener('change', () => box.checked ? enable(index, false) : disable(index))
        label.append(box, ` ${branch!.label}`)
        fieldset.appendChild(label)
        if (checked.some(term => term.equals(options[index]))) {
            box.checked = true
            enable(index, true)
        }
    })
    return wrapper
}

function createNodeLogicalOption(option: Term, config: Config): LogicalNodeOption | undefined {
    const nodeShape = config.formGenerator.getNodeShape(option)
    if (nodeShape?.properties.length) {
        return { kind: 'nodeShape', label: nodeShape.label, shape: option }
    }

    const propertyShape = config.formGenerator.getPropertyShape(option)
    if (propertyShape?.path) {
        return { kind: 'propertyShape', label: propertyShape.label, property: option }
    }
}

/** The shapes a branch names with sh:node, whether the branch is a node shape or a property shape. */
function referencedNodeShapes(option: Term, config: Config): Term[] {
    return config.formGenerator.getNodeShape(option)?.referencedNodeShapes
        ?? config.formGenerator.getPropertyShape(option)?.nodeShapes
        ?? []
}

function createPropertyLogicalOption(option: Term, index: number, parentTemplate: ShaclPropertyTemplate, config: Config): LogicalPropertyOption | undefined {
    const label = labelForPropertyLogicalOption(option, index, parentTemplate, config)
    const directNodeShape = config.formGenerator.getNodeShape(option)
    if (directNodeShape && directNodeShape.properties.length === 0 && !hasFormValueConstraints(directNodeShape.valueConstraints)) {
        return { kind: 'emptyNodeShape', label }
    }

    const nodeTargets = referencedNodeShapes(option, config)
    if (nodeTargets.length === 1) {
        const nodeShape = config.formGenerator.getNodeShape(nodeTargets[0])
        if (nodeShape && nodeShape.properties.length === 0 && !hasFormValueConstraints(nodeShape.valueConstraints)) {
            return { kind: 'emptyNodeShape', label }
        }
        if (nodeShape) {
            const template = parentTemplate.createTemplateForLogicalOption(nodeTargets[0], label)
            if (template) {
                template.label = label
                return { kind: 'template', label, template }
            }
        }
    }

    const template = parentTemplate.createTemplateForLogicalOption(option, `Alternative ${index + 1}`)
    if (!template) {
        return undefined
    }
    template.label = label
    if (template.extendedShapes.length || hasTemplateValueConstraints(template) || config.formGenerator.getPropertyShape(option)?.path) {
        return { kind: 'template', label, template }
    }
}

function labelForPropertyLogicalOption(option: Term, index: number, parentTemplate: ShaclPropertyTemplate, config: Config): string {
    const explicitLabel = config.store.getLabel(option, config.languages)
    if (explicitLabel) {
        return explicitLabel
    }

    const nodeTargets = referencedNodeShapes(option, config)
    if (nodeTargets.length === 1) {
        const nodeLabel = config.formGenerator.getNodeShape(nodeTargets[0])?.label
        if (nodeLabel) {
            return nodeLabel
        }
    }

    const template = parentTemplate.createTemplateForLogicalOption(option, `Alternative ${index + 1}`)
    if (!template) {
        return `Alternative ${index + 1}`
    }

    if (template.pathAlternatives?.length) {
        return template.pathAlternatives.map(path => template.getPathLabel(path)).join(' / ')
    }
    const branchHasPath = Boolean(config.formGenerator.getPropertyShape(option)?.path)
    if (branchHasPath && template.path && template.label && template.label !== parentTemplate.label && template.label !== 'unknown') {
        return template.label
    }

    return `Alternative ${index + 1}`
}

function hasTemplateValueConstraints(template: ShaclPropertyTemplate): boolean {
    return Boolean(
        template.extendedShapes.length ||
        template.datatype ||
        template.nodeKind ||
        template.class ||
        template.minLength !== undefined ||
        template.maxLength !== undefined ||
        template.minInclusive !== undefined ||
        template.maxInclusive !== undefined ||
        template.minExclusive !== undefined ||
        template.maxExclusive !== undefined ||
        template.pattern !== undefined ||
        template.shaclInValues?.length ||
        template.languageIn?.length ||
        template.hasValue
    )
}

function createEmptyNodeShapeMessage(): HTMLElement {
    const message = document.createElement('div')
    message.classList.add('logical-empty-state')
    message.innerText = 'No authoring fields are defined for this shape by the loaded shapes graph.'
    return message
}

function createValidationOnlyLogicalConstraint(): HTMLElement {
    const wrapper = document.createElement('div')
    wrapper.classList.add('shacl-or-constraint', 'validation-only')
    wrapper.hidden = true
    return wrapper
}

/** The value template of one branch, as the branch selector would build it; undefined when the branch has no authoring content. */
export function templateForLogicalOption(option: Term, parentTemplate: ShaclPropertyTemplate, config: Config): ShaclPropertyTemplate | undefined {
    const logicalOption = createPropertyLogicalOption(option, 0, parentTemplate, config)
    return logicalOption?.kind === 'template' ? logicalOption.template : undefined
}
