import { ShaclNode } from './form-dom/node'
import { NodeRegistry } from './form-dom/node-registry'
import { Config } from './config'
import { ClassInstanceProvider, Plugin, listPlugins, registerPlugin } from './plugin'
import { Store, DataFactory, Quad, NamedNode } from 'n3'
import { PREFIX_SHACL, REFERENCE_GRAPH, SHAPES_GRAPH } from './shacl/namespace'
import { Editor, Theme } from './theme'
import { serialize } from './serialize'
import { findLabel, prefixedName, removePrefixes } from './util'
import type { ResourceId } from './rdf'
import { Validator } from 'shacl-engine'
import { RokitCollapsible } from '@ro-kit/ui-widgets'

export class ShaclForm extends HTMLElement {
    static get observedAttributes() { return Config.dataAttributes() }

    config: Config
    // shape: ShaclNode | null = null
    nodeRegistry: NodeRegistry
    /** Historical alias for external code that inspected the previous field. */
    nodeCollection: NodeRegistry
    form: HTMLFormElement
    initDebounceTimeout: ReturnType<typeof setTimeout> | undefined

    private viewContainer: HTMLElement | undefined
    private breadcrumbContainer: HTMLElement | undefined
    private instanceListContainer: HTMLElement | undefined
    private unsubscribeAuthoring: (() => void) | undefined
    private commitRootButtonContainer: HTMLElement | undefined
    private activeRootNode: ShaclNode | undefined

    constructor(theme: Theme) {
        super()

        this.attachShadow({ mode: 'open' })
        this.form = document.createElement('form')
        this.config = new Config(theme, this.form)
        this.nodeRegistry = new NodeRegistry(this.config)
        this.nodeCollection = this.nodeRegistry
        this.form.addEventListener('change', ev => {
            ev.stopPropagation()
            if (this.config.editMode) {
                this.validate(true).then(report => {
                    this.dispatchChange(report)
                }).catch(e => { console.warn(e) })
            }
        })
        this.form.addEventListener('focus-node', (ev: Event) => {
            const customEvent = ev as CustomEvent;
            ev.stopPropagation();
            if (customEvent.detail.node) {
                this.setActiveNode(customEvent.detail.node);
            }
        })
    }

    connectedCallback() {
        this.shadowRoot!.prepend(this.form)
    }

    attributeChangedCallback() {
        this.config.updateAttributes(this)
        this.initialize()
    }

    private initialize() {
        clearTimeout(this.initDebounceTimeout)
        // set loading attribute on element so that hosting app can apply special css rules
        this.setAttribute('loading', '')
        // remove all child elements from form and show loading indicator
        this.form.replaceChildren(document.createTextNode(this.config.attributes.loading))
        this.initDebounceTimeout = setTimeout(async () => {
            try {
                await this.config.loader.loadGraphs()
                // remove loading indicator
                this.form.replaceChildren()
                // reset rendered node references
                this.config.renderedNodes.clear()
                this.activeRootNode = undefined
                // find root shacl shape
                this.nodeRegistry.build()
                
                if (this.nodeRegistry.rootNodes.length) {
                    // remove all previous css classes to have a defined state
                    this.form.classList.forEach(value => { this.form.classList.remove(value) })
                    this.form.classList.toggle('mode-edit', this.config.editMode)
                    this.form.classList.toggle('mode-view', !this.config.editMode)
                    // let theme add classes to form element
                    this.config.theme.apply(this.form)
                    // adopt stylesheets from theme and plugins
                    const styles: CSSStyleSheet[] = [this.config.theme.stylesheet];
                    const navigationStyleSheet = new CSSStyleSheet();
                    // Multiple root nodes support: add a breadcrumb
                    navigationStyleSheet.replaceSync(`
                        .breadcrumb-container { margin-bottom: 1rem; font-size: 0.9em; }
                        .breadcrumb-container a { color: var(--brand-color, #008877); cursor: pointer; text-decoration: underline; }
                        .breadcrumb-container span.separator { margin: 0 0.5em; }
                        .commit-root-container { display: flex; justify-content: flex-end; margin: 0.25rem 0 0.75rem; }
                        .commit-root-button { align-self: flex-end; }
                        .type-chip { align-self: flex-start; font: 0.78rem/1.4 ui-monospace, Menlo, monospace; color: #555; border: 1px solid #DDD; border-radius: 10px; padding: 0 0.55rem; margin: 0.15rem 0 0.35rem; overflow-wrap: anywhere; }
                        .shape-source { align-self: stretch; text-align: left; font: 0.72rem/1.3 ui-monospace, Menlo, monospace; color: #888; margin: 0 0 0.15rem; overflow-wrap: anywhere; }
                        .namespace-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-bottom: 1rem; }
                        .namespace-label { font-weight: 600; }
                        .namespace-add-row { flex: 1 0 100%; display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
                        .namespace-add-row[hidden] { display: none; }
                        .namespace-error { color: #c62828; }
                        .target-node-buttons { display: flex; flex-wrap: wrap; gap: 0.5rem; }
                        .node-id-namespace { margin-right: 0.35rem; }
                        .node-id-blank-toggle { margin-left: 0.5rem; white-space: nowrap; }
                        .node-id-fixed { margin-left: 0.5rem; color: #888; font-size: 0.85em; }
                        .instance-group { margin-bottom: 1.5rem; }
                        .instance-group-header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
                        .instance-items { list-style: none; padding: 0; margin: 0.5rem 0 0; }
                        .instance-item { display: flex; align-items: center; gap: 0.5rem; padding: 0.35rem 0; border-top: 1px solid rgba(128, 128, 128, 0.3); }
                        .instance-label { flex: 1; overflow: hidden; text-overflow: ellipsis; }
                        .instance-references { font-size: 0.8em; opacity: 0.7; }
                        .instance-empty { opacity: 0.6; font-style: italic; }
                        .instance-item { flex-wrap: wrap; }
                        .delete-panel { flex: 1 0 100%; padding: 0.6rem 0.75rem; margin-top: 0.25rem; border: 1px solid #e0b4b4; border-radius: 6px; background: #fff7f7; }
                        .delete-panel-title { font-weight: 600; margin-bottom: 0.25rem; }
                        .delete-panel-note { font-size: 0.9em; margin-bottom: 0.25rem; }
                        .delete-panel-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.5rem; }
                    `);
                    styles.push(navigationStyleSheet);

                    for (const plugin of listPlugins()) {
                        if (plugin.stylesheet) {
                            styles.push(plugin.stylesheet)
                        }
                    }
                    this.shadowRoot!.adoptedStyleSheets = styles

                    // Several shapes to create instances of, or instances to manage: list them.
                    this.instanceListContainer = undefined
                    this.viewContainer = undefined
                    this.unsubscribeAuthoring?.()
                    if (this.nodeRegistry.listMode) {
                        this.createNavigationUI()
                        this.showInstanceList()
                    } else {
                        // only one root node, display it directly
                        const rootNode = this.nodeRegistry.rootNodes[0]
                        this.activeRootNode = rootNode
                        this.form.appendChild(rootNode)
                        this.updateCommitRootButton(rootNode)
                    }
                    
                    if (this.config.editMode) {
                        // add submit button
                        if (this.config.attributes.submitButton !== null) {
                            const button = this.config.theme.createButton(this.config.attributes.submitButton || 'Submit', true)
                            button.addEventListener('click', (event) => {
                                event.preventDefault()
                                // let browser check form validity first
                                if (this.form.reportValidity()) {
                                    // now validate data graph
                                    this.validate().then(report => {
                                        if (report?.conforms) {
                                            // form and data graph are valid, so fire submit event
                                            this.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
                                        } else {
                                            // focus first invalid element
                                            this.focusFirstInvalidElement()
                                        }
                                    })
                                    } else {
                                    // Correction that came after the fork: shows validation errors
                                    this.validate().then(() => this.focusFirstInvalidElement())
                                }
                            })
                            this.form.appendChild(button)
                        }
                        await this.validate(true)
                    }
                } else if (this.config.store.countQuads(null, null, null, SHAPES_GRAPH) > 0) {
                    // raise error only when shapes graph is not empty
                    throw new Error('shacl root node shape not found')
                }
            } catch (e) {
                console.error(e)
                const errorDisplay = document.createElement('div')
                errorDisplay.innerText = String(e)
                this.form.replaceChildren(errorDisplay)
            }
            this.removeAttribute('loading')
        }, 200)
    }

    public serialize(format = 'text/turtle', graph = this.toRDF()): string {
        const quads = graph.getQuads(null, null, null, null)
        return serialize(quads, format, this.config.prefixes)
    }

    public toRDF(graph = new Store()): Store {
        graph.addQuads(this.preview().store.getQuads(null, null, null, null))
        return graph
    }

    /**
     * The authored graph as it stands: saved and loaded data with the active
     * draft written in. Works on a copy; nothing is saved.
     */
    private preview(includeEmptyActiveRootNode = false) {
        const preview = this.config.authoring.clone()
        for (const rootNode of this.getSerializableRootNodes(includeEmptyActiveRootNode)) {
            const edited = this.nodeRegistry.editing
            if (edited && !edited.equals(rootNode.nodeId)) {
                preview.rename(edited, rootNode.nodeId)
            }
            preview.save(rootNode.nodeId, rootNode.toDrafts())
        }
        return preview
    }

    public registerPlugin(plugin: Plugin) {
        registerPlugin(plugin)
        this.initialize()
    }

    public setTheme(theme: Theme) {
        this.config.theme = theme
        this.initialize()
    }

    public setClassInstanceProvider(provider: ClassInstanceProvider) {
        this.config.classInstanceProvider = provider
        this.initialize()
    }

    /* Returns the validation report */
    public async validate(ignoreEmptyValues = false, includeEmptyActiveRootNode = false): Promise<any> {
        for (const elem of this.form.querySelectorAll(':scope .validation-error')) {
            elem.remove()
        }
        for (const elem of this.form.querySelectorAll(':scope .validation-summary')) {
            elem.remove()
        }
        for (const elem of this.form.querySelectorAll(':scope .property-instance')) {
            elem.classList.remove('invalid')
            if (((elem.querySelector(':scope > .editor')) as Editor)?.value) {
                elem.classList.add('valid')
            } else {
                elem.classList.remove('valid')
            }
        }

        const preview = this.preview(includeEmptyActiveRootNode)
        // Root instances are validated against the shape they were authored with. This is
        // required in case of missing sh:targetClass in the root shape. The triples live in
        // a scratch store, so they never reach the exported graph.
        const targets = new Store()
        for (const resource of preview.list({ root: true })) {
            if (resource.shape) {
                targets.add(new Quad(resource.shape as any, DataFactory.namedNode(PREFIX_SHACL + 'targetNode'), resource.id, this.config.valuesGraphId))
            }
        }
        try {
            const dataset = this.createValidationDataset(preview.store, targets)
            const report = await new Validator(dataset, { details: true, factory: DataFactory }).validate({ dataset })
            const unmappedResults: any[] = []

            for (const result of this.flattenValidationResults(report.results)) {
                let mappedInline = false
                if (result.focusNode?.ptrs?.length) {
                    for (const ptr of result.focusNode.ptrs) {
                        const focusNode = ptr._term
                        // result.path can be empty, e.g. if a focus node does not contain a required property node
                        if (result.path?.length) {
                            const paths = this.getValidationPathPredicates(result)
                            // try to find most specific editor elements first
                            let invalidElements = this.findInvalidElementsForPaths(focusNode.id, paths)

                            for (const invalidElement of invalidElements) {
                                if (invalidElement.classList.contains('editor')) {
                                    // this is a property shape violation
                                    if (!ignoreEmptyValues || (invalidElement as Editor).value) {
                                        let parent: HTMLElement | null = invalidElement.parentElement!
                                        parent.classList.add('invalid')
                                        parent.classList.remove('valid')
                                            parent.appendChild(this.createValidationErrorDisplay(result))
                                            mappedInline = true
                                            do {
                                                if (parent instanceof RokitCollapsible || parent instanceof HTMLDetailsElement) {
                                                    parent.open = true
                                            }
                                            parent = parent.parentElement
                                        } while (parent)
                                    }
                                } else if (!ignoreEmptyValues) {
                                    // this is a node shape violation
                                    invalidElement.classList.add('invalid')
                                    invalidElement.classList.remove('valid')
                                    invalidElement.appendChild(this.createValidationErrorDisplay(result, 'node'))
                                    mappedInline = true
                                }
                            }
                        } else if (!ignoreEmptyValues) {
                            const nodeElement = this.form.querySelector(`:scope [data-node-id='${focusNode.id}']`)
                            nodeElement?.prepend(this.createValidationErrorDisplay(result, 'node'))
                            mappedInline = Boolean(nodeElement)
                        }
                    }
                }
                if (!mappedInline && !ignoreEmptyValues) {
                    unmappedResults.push(result)
                }
            }
            if (unmappedResults.length) {
                this.form.prepend(this.createValidationSummary(unmappedResults))
            }
            return report
        } catch(e) {
            console.error(e)
            return false
        }
    }

    private createValidationErrorDisplay(validatonResult?: any, clazz?: string): HTMLElement {
        const messageElement = document.createElement('span')
        messageElement.classList.add('validation-error')
        if (clazz) {
            messageElement.classList.add(clazz)
        }
        if (validatonResult) {
            messageElement.title = this.getValidationMessages(validatonResult).join('\n')
        }
        if (!messageElement.title) {
            messageElement.title = 'Validation failed'
        }
        return messageElement
    }

    private createValidationSummary(results: any[]): HTMLElement {
        const summary = document.createElement('div')
        summary.classList.add('validation-summary')

        const heading = document.createElement('strong')
        heading.innerText = 'Validation issues'
        summary.appendChild(heading)

        const list = document.createElement('ul')
        for (const result of this.uniqueValidationResults(results)) {
            const item = document.createElement('li')
            const details = [
                this.formatValidationFocusNodes(result),
                this.formatValidationPath(result),
                this.getValidationMessages(result).join('; ') || 'Validation failed',
            ].filter(Boolean)
            item.innerText = details.join(' - ')
            list.appendChild(item)
        }
        summary.appendChild(list)
        return summary
    }

    private uniqueValidationResults(results: any[]): any[] {
        return [...new Map(results.map(result => [
            [
                this.formatValidationFocusNodes(result),
                this.formatValidationPath(result),
                this.getValidationMessages(result).join('\n'),
            ].join('|'),
            result,
        ])).values()]
    }

    private formatValidationFocusNodes(result: any): string | undefined {
        const focusNodes = result.focusNode?.ptrs
            ?.map((ptr: any) => ptr._term?.value || ptr._term?.id)
            ?.filter(Boolean)
            ?.map((value: string) => removePrefixes(value, this.config.prefixes))
        return focusNodes?.length ? `Focus: ${[...new Set(focusNodes)].join(', ')}` : undefined
    }

    private formatValidationPath(result: any): string | undefined {
        const paths = this.getValidationPathPredicates(result)
            .map(path => removePrefixes(path.id, this.config.prefixes))
        return paths.length ? `Path: ${[...new Set(paths)].join(', ')}` : undefined
    }

    private createNavigationUI() {
        this.instanceListContainer = document.createElement('div')
        this.instanceListContainer.className = 'instance-list-container'
        this.viewContainer = document.createElement('div')
        this.viewContainer.className = 'view-container'
        this.form.appendChild(this.instanceListContainer)
        this.form.appendChild(this.viewContainer)
        // the list follows the engine: saved, edited and deleted instances show up at once
        this.unsubscribeAuthoring = this.config.authoring.subscribe(() => {
            if (this.instanceListContainer && this.instanceListContainer.style.display !== 'none') {
                this.renderInstanceList()
            }
        })
    }

    private setActiveNode(node: ShaclNode) {
        this.activeRootNode = this.getTopLevelNode(node);
        if (this.viewContainer) {
            this.viewContainer.replaceChildren(node);
        } else {
            const displayNode = this.activeRootNode;
            const visibleNode = this.form.querySelector(':scope > shacl-node');
            if (visibleNode && visibleNode !== displayNode) {
                visibleNode.replaceWith(displayNode);
            } else if (!visibleNode) {
                this.form.appendChild(displayNode);
            }
        }
        if (this.instanceListContainer) {
            this.instanceListContainer.style.display = 'none';
        }
        this.updateBreadcrumb(node);
        this.updateCommitRootButton(node);
        this.refreshReusablePropertyOptions();
    }

    /** Shows the instance list. A draft that edits a saved instance is dropped; new drafts wait in their shape's slot. */
    private showInstanceList() {
        const active = this.activeRootNode
        if (active && this.nodeRegistry.isEditDraft(active)) {
            this.nodeRegistry.closeEdit(active)
        }
        this.activeRootNode = undefined;
        this.viewContainer?.replaceChildren();
        if (this.breadcrumbContainer) {
            this.breadcrumbContainer.remove();
            this.breadcrumbContainer = undefined;
        }
        this.removeCommitRootButton();
        if (this.instanceListContainer) {
            this.instanceListContainer.style.display = 'block';
            this.renderInstanceList()
        }
    }

    private instanceLabel(id: { value: string }, node: any): string {
        return findLabel(this.config.authoring.store.getQuads(node, null, null, null), this.config.languages) || removePrefixes(id.value, this.config.prefixes)
    }

    private renderInstanceList() {
        if (!this.instanceListContainer) {
            return
        }
        const engine = this.config.authoring
        const slots = this.nodeRegistry.rootNodes
        // nodes named by sh:targetNode are offered only for the shapes the host listed in data-shape-subject
        const targetNodesOf = (slot: ShaclNode) => this.config.attributes.shapeSubject
            ? (this.config.formGenerator.getNodeShape(slot.shaclSubject)?.targetNodes || []).filter(node => node.termType === 'NamedNode')
            : []
        const groups = slots.map(slot => ({
            shapeId: slot.shaclSubject.value,
            targetNodes: targetNodesOf(slot).map(node => ({
                iri: node.value,
                label: prefixedName(node.value, this.config.prefixes),
                exists: Boolean(engine.get(node as ResourceId)) || engine.store.countQuads(node, null, null, null) > 0,
            })),
            label: this.config.store.getLabel(slot.shaclSubject, this.config.languages) || removePrefixes(slot.shaclSubject.value, this.config.prefixes),
            draftInProgress: slot.hasSerializableValue(),
            instances: engine.list({ root: true, shape: slot.shaclSubject }).map(resource => ({
                id: resource.id.value,
                label: this.instanceLabel(resource.id, resource.id),
                references: engine.referencesTo(resource.id).length,
            })),
        }))
        const instancesOf = (group: number) => engine.list({ root: true, shape: slots[group].shaclSubject })
        const list = this.config.theme.createInstanceList(groups, {
            onNew: group => this.setActiveNode(slots[group]),
            onCreateTargetNode: (group, target) => {
                const node = targetNodesOf(slots[group])[target]
                if (node) {
                    this.setActiveNode(this.nodeRegistry.openForTarget(slots[group].shaclSubject, node as NamedNode))
                }
            },
            onEdit: (group, instance) => {
                const resource = instancesOf(group)[instance]
                if (resource) {
                    this.setActiveNode(this.nodeRegistry.openForEdit(resource))
                }
            },
            onDelete: (group, instance) => {
                const resource = instancesOf(group)[instance]
                if (resource) {
                    this.showDeletePanel(resource.id)
                }
            },
        })
        if (!this.config.editMode) {
            this.instanceListContainer.replaceChildren(list)
            return
        }
        const bar = this.config.theme.createNamespaceBar({
            namespaces: this.config.knownNamespaces(),
            current: this.config.defaultNamespace,
            onSelect: namespace => this.setDefaultNamespace(namespace),
            onAdd: (prefix, iri) => {
                const error = this.config.addNamespace(prefix, iri)
                if (!error) {
                    this.setDefaultNamespace(iri)
                }
                return error
            },
        })
        this.instanceListContainer.replaceChildren(bar, list)
    }

    /** New nodes get this namespace; the empty drafts waiting in their slots are rebuilt to pick it up. */
    private setDefaultNamespace(namespace: string) {
        this.config.defaultNamespace = namespace
        for (const slot of [...this.nodeRegistry.rootNodes]) {
            if (!slot.hasSerializableValue()) {
                this.nodeRegistry.replaceRootNode(slot)
            }
        }
        this.renderInstanceList()
    }

    /** Shows the delete panel under the instance; nothing is deleted until a button of the panel is clicked. */
    private showDeletePanel(id: ResourceId) {
        const engine = this.config.authoring
        const item = [...(this.instanceListContainer?.querySelectorAll<HTMLElement>('.instance-item') || [])]
            .find(candidate => candidate.dataset.nodeId === id.value)
        if (!item) {
            return
        }
        item.querySelector('.delete-panel')?.remove()
        const referencedBy = [...new Set(engine.referencesTo(id).map(quad => this.instanceLabel(quad.subject, quad.subject)))]
        const panel = this.config.theme.createDeletePanel({
            label: this.instanceLabel(id, id),
            referencedBy,
            nestedCount: engine.dependentsOf(id).length,
            onDelete: withNested => { this.deleteInstance(id, withNested).catch(error => console.warn(error)) },
            onCancel: () => panel.remove(),
        })
        item.appendChild(panel)
    }

    private async deleteInstance(id: ResourceId, withNested: boolean) {
        this.config.authoring.deleteResource(id, { cascade: withNested })
        this.refreshReusablePropertyOptions()
        this.dispatchChange(await this.validate(true))
    }

    /** window.confirm where there is a window to ask; environments without one go ahead. */
    private confirmAction(message: string): boolean {
        return typeof window.confirm === 'function' ? window.confirm(message) : true
    }

    private updateBreadcrumb(node: ShaclNode) {
        if (this.breadcrumbContainer) {
            this.breadcrumbContainer.remove();
        }

        const path: { label: string, node: ShaclNode }[] = [];
        let current: ShaclNode | undefined = node;
        while (current) {
            let label = '';
            if (current.parent) {
                // nested node, use the label from the parent property
                label = current.parentPropertyLabel || 'Nested Section';
            } else {
                 // root node, find its sh:name or rdfs:label
                 label = findLabel(this.config.store.getQuads(current.shaclSubject, null, null, null), this.config.languages) || current.shaclSubject.value;
            }
            path.unshift({ label, node: current });
            current = current.parent;
        }

        const breadcrumbItems: { label: string, action: () => void }[] = [];
        // way back to the instance list
        if (this.instanceListContainer) {
            breadcrumbItems.push({
                label: 'Instances',
                action: () => this.leaveToInstanceList()
            });
        }

        // add intermediate path items (all except the last one, which is the active item)
        for (let i = 0; i < path.length - 1; i++) {
            const item = path[i];
            breadcrumbItems.push({ label: item.label, action: () => this.setActiveNode(item.node) });
        }

        const activeItemLabel = path.length > 0 ? path[path.length - 1].label : 'Unknown';
        this.breadcrumbContainer = this.config.theme.createBreadcrumb(breadcrumbItems, activeItemLabel);
        this.form.prepend(this.breadcrumbContainer);
    }

    private updateCommitRootButton(node: ShaclNode) {
        this.removeCommitRootButton();
        if (!this.config.editMode || this.nodeRegistry.directEdit) {
            return;
        }

        const rootNode = this.getTopLevelNode(node);
        const label = findLabel(this.config.store.getQuads(rootNode.shaclSubject, null, null, null), this.config.languages) || 'node';
        const editing = this.nodeRegistry.isEditDraft(rootNode);
        const button = this.config.theme.createButton(editing ? `Save ${label}` : `Add ${label}`, true);
        button.classList.add('commit-root-button');
        button.title = editing ? `Save the changes to this ${label}.` : `Create another root instance of ${label}.`;
        button.addEventListener('click', (event) => {
            event.preventDefault();
            this.commitActiveRootNode().catch(error => console.warn(error));
        });

        const container = document.createElement('div');
        container.className = 'commit-root-container';
        container.appendChild(button);
        this.commitRootButtonContainer = container;

        if (this.breadcrumbContainer) {
            this.breadcrumbContainer.after(container);
        } else {
            this.form.prepend(container);
        }
    }

    private removeCommitRootButton() {
        if (this.commitRootButtonContainer) {
            this.commitRootButtonContainer.remove();
            this.commitRootButtonContainer = undefined;
        }
    }

    /** Back to the list from a draft; edits to a saved instance are only kept by saving them. */
    private leaveToInstanceList() {
        const active = this.activeRootNode
        if (active && this.nodeRegistry.isEditDraft(active) && active.hasSerializableValue()
            && !this.confirmAction('Discard the changes that were not saved?')) {
            return
        }
        this.showInstanceList()
    }

    private async commitActiveRootNode() {
        const rootNode = this.activeRootNode;
        if (!rootNode || this.nodeRegistry.directEdit) {
            return;
        }
        if (!this.form.reportValidity()) {
            return;
        }

        const report = await this.validate(false, true);
        if (!report?.conforms) {
            this.focusFirstInvalidElement();
            return;
        }

        const wasEdit = this.nodeRegistry.isEditDraft(rootNode)
        this.nodeRegistry.saveRoot(rootNode);
        this.refreshReusablePropertyOptions();
        if (wasEdit) {
            this.nodeRegistry.closeEdit(rootNode)
        }
        const replacement = wasEdit ? undefined : this.nodeRegistry.replaceRootNode(rootNode);
        if (this.instanceListContainer) {
            this.activeRootNode = undefined
            this.showInstanceList()
        } else if (replacement) {
            this.setActiveNode(replacement);
        }
        const updatedReport = await this.validate(true);
        this.dispatchChange(updatedReport);
    }

    private getSerializableRootNodes(includeEmptyActiveRootNode = false): ShaclNode[] {
        return this.nodeRegistry.getSerializableRootNodes(this.activeRootNode, includeEmptyActiveRootNode)
    }

    private getTopLevelNode(node: ShaclNode): ShaclNode {
        let current = node
        while (current.parent) {
            current = current.parent
        }
        return current
    }

    /** Shapes, the authored graph, imported documents and the validation targets (reference data from class providers is left out). */
    private createValidationDataset(data: Store, targets: Store): Store {
        const dataset = new Store()
        dataset.addQuads(this.config.store.getQuads(null, null, null, null))
        dataset.addQuads(data.getQuads(null, null, null, null))
        dataset.addQuads(this.config.referenceStore.getQuads(null, null, null, null).filter(quad => !quad.graph.equals(REFERENCE_GRAPH)))
        dataset.addQuads(targets.getQuads(null, null, null, null))
        return dataset
    }

    private dispatchChange(report: any) {
        this.dispatchEvent(new CustomEvent('change', { bubbles: true, cancelable: false, composed: true, detail: { 'valid': report?.conforms, 'report': report } }))
    }

    private focusFirstInvalidElement() {
        const invalidEditor = this.form.querySelector(':scope .invalid > .editor')
        if (invalidEditor) {
            (invalidEditor as HTMLElement).focus()
        } else {
            this.form.querySelector(':scope .invalid')?.scrollIntoView()
        }
    }

    private flattenValidationResults(results: any[]): any[] {
        return results.flatMap(result => {
            if (result.results?.length) {
                return this.flattenValidationResults(result.results)
            }
            return [result]
        })
    }

    private getValidationPathPredicates(result: any): { id: string }[] {
        return result.path?.flatMap((path: any) => path.predicates || []) || []
    }

    private findInvalidElementsForPaths(focusNodeId: string, paths: { id: string }[]): NodeListOf<Element> | Element[] {
        // A property sits directly under its node, or under a property group. Its
        // instances sit directly under the property, under a group, or under the
        // <details> wrapper that data-collapse adds (class "collapsible").
        const propertyContainers = ['', '.shacl-group > ', '.collapsible > ']
        const instanceKinds = ['.property-instance', '.alternative-path-constraint']
        const select = (nodePrefixes: string[], suffix: string, path: string) => nodePrefixes
            .flatMap(nodePrefix => propertyContainers.flatMap(container => instanceKinds.map(kind =>
                `:scope ${nodePrefix}> shacl-property > ${container}${kind}[data-path='${path}']${suffix}`)))
            .join(',')

        for (const path of paths) {
            // try the most specific elements first: the editors
            const invalidElements = this.form.querySelectorAll(
                select([`shacl-node[data-node-id='${focusNodeId}'] `, `shacl-node[data-node-id='${focusNodeId}'] > .shacl-group `], ' > .editor', path.id))
            if (invalidElements.length > 0) {
                return invalidElements
            }
        }

        for (const path of paths) {
            const invalidElements = this.form.querySelectorAll(
                select([`[data-node-id='${focusNodeId}'] `], '', path.id))
            if (invalidElements.length > 0) {
                return invalidElements
            }
        }

        return []
    }

    private getValidationMessages(result: any): string[] {
        const messages: string[] = []
        for (const message of result.message || []) {
            if (message.value?.trim()) {
                messages.push(message.value.trim())
            }
        }
        for (const nestedResult of result.results || []) {
            messages.push(...this.getValidationMessages(nestedResult))
        }

        const constraint = result.constraintComponent?.value || result.sourceConstraintComponent?.value
        if (messages.length === 0 && constraint) {
            messages.push(removePrefixes(constraint, this.config.prefixes))
        }
        return [...new Set(messages)]
    }

    private refreshReusablePropertyOptions() {
        for (const property of this.form.querySelectorAll('shacl-property')) {
            (property as HTMLElement & { refreshReusableOptions?: () => void }).refreshReusableOptions?.()
        }
    }
}
