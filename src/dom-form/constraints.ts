import { BlankNode, Literal, NamedNode, Quad } from 'n3'
import { Term } from '@rdfjs/types'
import { ShaclNode } from "./node"
import { ShaclProperty, createPropertyInstance } from "./property"
import { Config } from '../config'
import { PREFIX_SHACL, RDF_PREDICATE_TYPE, SHACL_PREDICATE_CLASS, SHACL_PREDICATE_TARGET_CLASS, SHACL_PREDICATE_NODE_KIND, SHACL_OBJECT_IRI, SHACL_PREDICATE_PROPERTY } from '../shacl/namespace'
import type { ShaclPropertyTemplate } from './property-template'
import { UNAVAILABLE_ALTERNATIVE_BRANCH_MESSAGE } from './ui-messages'
import { hasFormValueConstraints } from '../form-shape'

type LogicalNodeOption =
    | { kind: 'nodeShape'; label: string; shape: Term }
    | { kind: 'anonymousProperties'; label: string; properties: Term[] }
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
            const option = createNodeLogicalOption(options[i], i, config)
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
                const formShape = config.formShapes.getNodeShape(selectedOption.shape)
                for (const formProperty of formShape?.properties || []) {
                    const prop = new ShaclProperty(formProperty.id as NamedNode | BlankNode, context, config, undefined, formProperty)
                    prop.style.display = 'block';
                    prop.classList.add('w-100');
                    contentContainer.appendChild(prop)
                }
            } else if (selectedOption?.kind === 'anonymousProperties') {
                for (const propertySubject of selectedOption.properties) {
                    const formProperty = config.formShapes.getPropertyShape(propertySubject)
                    const prop = new ShaclProperty(propertySubject as NamedNode | BlankNode, context, config, undefined, formProperty)
                    prop.style.display = 'block';
                    prop.classList.add('w-100');
                    contentContainer.appendChild(prop)
                }
            } else if (selectedOption?.kind === 'propertyShape') {
                const formProperty = config.formShapes.getPropertyShape(selectedOption.property)
                const prop = new ShaclProperty(selectedOption.property as NamedNode | BlankNode, context, config, undefined, formProperty)
                prop.style.display = 'block';
                prop.classList.add('w-100');
                contentContainer.appendChild(prop)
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

function createNodeLogicalOption(option: Term, index: number, config: Config): LogicalNodeOption | undefined {
    const nodeShape = config.formShapes.getNodeShape(option)
    if (nodeShape?.properties.length) {
        return { kind: 'nodeShape', label: nodeShape.label, shape: option }
    }

    const propertyShape = config.formShapes.getPropertyShape(option)
    if (propertyShape?.path) {
        return { kind: 'propertyShape', label: propertyShape.label, property: option }
    }

    const properties = config.store.getObjects(option, SHACL_PREDICATE_PROPERTY, null)
    if (properties.length) {
        const labels = properties
            .map(property => config.formShapes.getPropertyShape(property)?.label)
            .filter((label): label is string => Boolean(label))
        return {
            kind: 'anonymousProperties',
            label: labels.length ? labels.join(' / ') : `Alternative ${index + 1}`,
            properties,
        }
    }
}

function createPropertyLogicalOption(option: Term, index: number, parentTemplate: ShaclPropertyTemplate, config: Config): LogicalPropertyOption | undefined {
    const label = labelForPropertyLogicalOption(option, index, parentTemplate, config)
    const directNodeShape = config.formShapes.getNodeShape(option)
    if (directNodeShape && directNodeShape.properties.length === 0 && !hasFormValueConstraints(directNodeShape.valueConstraints)) {
        return { kind: 'emptyNodeShape', label }
    }

    const nodeTargets = config.store.getObjects(option, `${PREFIX_SHACL}node`, null)
    if (nodeTargets.length === 1) {
        const nodeShape = config.formShapes.getNodeShape(nodeTargets[0])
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
    if (template.extendedShapes.length || hasTemplateValueConstraints(template) || config.formShapes.getPropertyShape(option)?.path || config.store.countQuads(option, `${PREFIX_SHACL}path`, null, null) > 0) {
        return { kind: 'template', label, template }
    }
}

function labelForPropertyLogicalOption(option: Term, index: number, parentTemplate: ShaclPropertyTemplate, config: Config): string {
    const explicitLabel = config.shaclShapes.getLabel(option)
    if (explicitLabel) {
        return explicitLabel
    }

    const nodeTargets = config.store.getObjects(option, `${PREFIX_SHACL}node`, null)
    if (nodeTargets.length === 1) {
        const nodeLabel = config.formShapes.getNodeShape(nodeTargets[0])?.label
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
    const branchHasPath = config.store.countQuads(option, `${PREFIX_SHACL}path`, null, null) > 0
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

/** Finds the branch of a property-level sh:or / sh:xone that an existing value belongs to. */
export function matchLogicalOption(subjects: Term[], value: Term, config: Config): Term | undefined {
    // TODO: temporary legacy DOM-form resolver. This inspects branch SHACL
    // quads to decide which already-existing value should be displayed.
    // It should move to RDF binding / Form Data once authored graph state is
    // no longer owned by the DOM.
    if (value instanceof Literal) {
        const valueType = value.datatype
        for (const subject of subjects) {
            const options = config.store.getQuads(subject, null, null, null)
            for (const quad of options) {
                if (quad.predicate.value === `${PREFIX_SHACL}datatype` && quad.object.equals(valueType)) {
                    return subject
                }
            }
        }
    } else {
        const types = config.lookup.getObjects(value, RDF_PREDICATE_TYPE, null)
        for (const subject of subjects) {
            const options = config.store.getQuads(subject, null, null, null)
            for (const quad of options) {
                if (types.length > 0) {
                    if (quad.predicate.value === `${PREFIX_SHACL}node`) {
                        for (const type of types) {
                            if (config.store.getQuads(quad.object, SHACL_PREDICATE_TARGET_CLASS, type, null).length > 0) {
                                return subject
                            }
                        }
                    }
                    if (quad.predicate.equals(SHACL_PREDICATE_CLASS)) {
                        for (const type of types) {
                            if (quad.object.equals(type)) {
                                return subject
                            }
                        }
                    }
                } else if (quad.predicate.value === `${PREFIX_SHACL}node` && nodeShapeHasDataFor(quad.object, value, config)) {
                    // untyped node: take the branch whose node shape describes data the node already has
                    return subject
                } else if (quad.predicate.equals(SHACL_PREDICATE_NODE_KIND) && quad.object.equals(SHACL_OBJECT_IRI)) {
                    return subject
                }
            }
        }
    }
    return undefined
}

export function resolveShaclOrConstraintOnProperty(subjects: Term[], value: Term, config: Config): Quad[] {
    const matched = matchLogicalOption(subjects, value, config)
    if (matched) {
        return config.store.getQuads(matched, null, null, null)
    }
    console.error('couldn\'t resolve sh:or/sh:xone on property for value', value)
    return []
}

/** The value template of one branch, as the branch selector would build it; undefined when the branch has no authoring content. */
export function templateForLogicalOption(option: Term, parentTemplate: ShaclPropertyTemplate, config: Config): ShaclPropertyTemplate | undefined {
    const logicalOption = createPropertyLogicalOption(option, 0, parentTemplate, config)
    return logicalOption?.kind === 'template' ? logicalOption.template : undefined
}

/** True when the value already has data for a property that the node shape describes. */
function nodeShapeHasDataFor(nodeShape: Term, value: Term, config: Config): boolean {
    return (config.formShapes.getNodeShape(nodeShape)?.properties || []).some(property =>
        [property.writablePath, ...(property.pathAlternatives || [])]
            .some(path => path && config.lookup.countQuads(value, path, null, null) > 0))
}

export function resolveShaclOrConstraintOnNode(subjects: Term[], value: Term, config: Config): Term[] {
    // TODO: temporary legacy DOM-form resolver. FormLogicalAlternative is now
    // the source of branch structure; this raw query only preserves existing
    // branch matching for previously loaded data.
    for (const subject of subjects) {
        const propertySubjects = config.store.getObjects(subject, SHACL_PREDICATE_PROPERTY, null)
        // A branch matches when the value already has data for any of its properties.
        const subjectMatches = propertySubjects.some(propertySubject =>
            config.store.getObjects(propertySubject, `${PREFIX_SHACL}path`, null)
                .some(path => config.lookup.countQuads(value, path, null, null) > 0))
        if (subjectMatches) {
            return propertySubjects
        }
    }

    console.error('couldn\'t resolve sh:or/sh:xone on node for value', value)
    return []
}
