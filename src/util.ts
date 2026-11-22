import { Literal, NamedNode, Prefixes, Quad, Store } from 'n3'
import { PREFIX_FOAF, PREFIX_RDFS, PREFIX_SHACL, PREFIX_SKOS, REFERENCE_GRAPH, RDFS_PREDICATE_SUBCLASS_OF, RDF_PREDICATE_TYPE, SHAPES_GRAPH, SKOS_PREDICATE_BROADER, SKOS_PREDICATE_NARROWER } from './shacl/namespace'
import { Term } from '@rdfjs/types'
import { QuadSource } from './rdf'
import { InputListEntry } from './theme'
import { ShaclPropertyTemplate } from './dom-form/property-template'
import { ShaclNode } from './dom-form/node'

export { extractLists } from './rdf/reader'

export function findObjectValueByPredicate(quads: Quad[], predicate: string, prefix: string = PREFIX_SHACL, languages?: string[]): string {
    let result = ''
    const object = findObjectByPredicate(quads, predicate, prefix, languages)
    if (object) {
        result = object.value
    }
    return result
}

export function findObjectByPredicate(quads: Quad[], predicate: string, prefix: string = PREFIX_SHACL, languages?: string[]): Term | undefined {
    let candidate: Term | undefined
    const prefixedPredicate = prefix + predicate

    if (languages?.length) {
        for (const language of languages) {
            for (const quad of quads) {
                if (quad.predicate.value === prefixedPredicate) {
                    if (quad.object.id.endsWith(`@${language}`)) {
                        return quad.object
                    }
                    else if (quad.object.id.indexOf('@') < 0) {
                        candidate = quad.object
                    } else if (!candidate) {
                        candidate = quad.object
                    }
                }
            }
        }
    } else {
        for (const quad of quads) {
            if (quad.predicate.value === prefixedPredicate) {
                return quad.object
            }
        }
    }
    return candidate
}

export function focusFirstInputElement(context: HTMLElement) {
    (context.querySelector('.editor') as HTMLElement)?.focus()
}

export function findLabel(quads: Quad[], languages: string[]): string {
    return findObjectValueByPredicate(quads, 'name', PREFIX_SHACL, languages) ||
    findObjectValueByPredicate(quads, 'prefLabel', PREFIX_SKOS, languages) ||
    findObjectValueByPredicate(quads, 'label', PREFIX_RDFS, languages) ||
    findObjectValueByPredicate(quads, 'name', PREFIX_FOAF, languages)
}

export function createInputListEntries(subjects: Term[], source: QuadSource, languages: string[]): InputListEntry[] {
    const entries: InputListEntry[] = []
    for (const subject of subjects) {
        entries.push({ value: subject, label: findLabel(source.getQuads(subject, null, null, null), languages), children: [] })
    }
    return entries
}

/** An IRI as prefix:local when a known namespace matches (the longest one), else its last segment. */
export function prefixedName(iri: string, prefixes: Prefixes): string {
    let best: { prefix: string, namespace: string } | undefined
    for (const [prefix, value] of Object.entries(prefixes)) {
        const namespace = typeof value === 'string' ? value : (value as { value?: string }).value
        if (namespace && iri.startsWith(namespace) && iri.length > namespace.length && (!best || namespace.length > best.namespace.length)) {
            best = { prefix, namespace }
        }
    }
    return best ? `${best.prefix}:${iri.slice(best.namespace.length)}` : localName(iri)
}

/** The last segment of an IRI: what follows the final / or #. */
export function localName(iri: string): string {
    return iri.split(/[\/#]/).filter(Boolean).pop() || iri
}

export function removePrefixes(id: string, prefixes: Prefixes): string {
    for (const key in prefixes) {
        // need to ignore type check. 'prefix' is a string and not a NamedNode<string> (seems to be a bug in n3 typings)
        // @ts-ignore
        const namespace = typeof prefixes[key] === 'string' ? prefixes[key] : prefixes[key].value
        id = id.replace(namespace, '')
    }
    if (/^https?:\/\//.test(id)) {
        return id.split(/[\/#]/).filter(Boolean).pop() || id
    }
    return id
}

function findClassInstancesFromOwlImports(clazz: NamedNode, context: ShaclNode | ShaclPropertyTemplate, shapesGraph: Store, instances: Term[], alreadyCheckedImports = new Set<string>()) {
    for (const owlImport of context.owlImports) {
        if (!alreadyCheckedImports.has(owlImport.id)) {
            alreadyCheckedImports.add(owlImport.id)
            instances.push(...shapesGraph.getSubjects(RDF_PREDICATE_TYPE, clazz, owlImport))
        }
    }
    if (context.parent) {
        findClassInstancesFromOwlImports(clazz, context.parent, shapesGraph, instances, alreadyCheckedImports)
    }
}

export function findInstancesOf(clazz: NamedNode, template: ShaclPropertyTemplate): InputListEntry[] {
    // if template has sh:in, then just use that as class instances
    if (template.shaclIn) {
        const list = template.config.lists[template.shaclIn]
        return createInputListEntries(list?.length ? list : [], template.config.lookup, template.config.languages)
    } else {
        // find instances in the shapes graph
        const instances = template.config.store.getSubjects(RDF_PREDICATE_TYPE, clazz, SHAPES_GRAPH)
        // find instances provided as reference data for linking
        instances.push(...template.config.referenceStore.getSubjects(RDF_PREDICATE_TYPE, clazz, REFERENCE_GRAPH))
        // find instances in the data graph
        instances.push(...template.config.authoring.store.getSubjects(RDF_PREDICATE_TYPE, clazz, null)
            // saved resources are offered separately, as nodes to reuse from this form
            .filter(subject => !template.config.authoring.get(subject as any)))
        // find instances in imported taxonomies
        findClassInstancesFromOwlImports(clazz, template, template.config.referenceStore, instances)

        // initialize structures needed for building a class instance hierarchy
        const nodes = new Map<string, InputListEntry>()   // URI -> InputListEntry
        const childToParent = new Map<string, string>() // URI -> parentURI

        // initialize all instances as InputListEntry's with no children
        for (const instance of instances) {
            nodes.set(instance.id, { value: instance, label: findLabel(template.config.lookup.getQuads(instance, null, null, null), template.config.languages), children: [] })
        }

        // record broader/narrower/subClassOf hierarchical relationships
        for (const instance of instances) {
            for (const parent of template.config.lookup.getObjects(instance, SKOS_PREDICATE_BROADER, null)) {
                if (nodes.has(parent.id)) {
                    childToParent.set(instance.id, parent.id)
                }
            }
            for (const child of template.config.lookup.getObjects(instance, SKOS_PREDICATE_NARROWER, null)) {
                if (nodes.has(child.id)) {
                    childToParent.set(child.id, instance.id)
                }
            }
            for (const parent of template.config.lookup.getObjects(instance, RDFS_PREDICATE_SUBCLASS_OF, null)) {
                if (nodes.has(parent.id)) {
                    childToParent.set(instance.id, parent.id)
                }
            }
        }

        // build hierarchy by nesting children under parents
        for (const [child, parent] of childToParent.entries()) {
            nodes.get(parent)?.children?.push(nodes.get(child)!)
        }

        // find root nodes (no parent relationship)
        const roots: InputListEntry[] = []
        for (const [uri, node] of nodes.entries()) {
            if (!childToParent.has(uri)) {
                roots.push(node)
            }
        }

        // add sub class instances
        for (const subClass of template.config.lookup.getSubjects(RDFS_PREDICATE_SUBCLASS_OF, clazz, null)) {
            roots.push(...findInstancesOf(subClass as NamedNode, template))
        }
        return roots
    }
}

export function isURL(input: string): boolean {
    let url: URL
    try {
        url = new URL(input)
    } catch (_) {
        return false
    }
    return url.protocol === 'http:' || url.protocol === 'https:'
}

export function prioritizeByLanguage(languages: string[], text1?: Literal, text2?: Literal): Literal | undefined {
    if (text1 === undefined) {
        return text2
    }
    if (text2 === undefined) {
        return text1
    }
    const index1 = languages.indexOf(text1.language)
    if (index1 < 0) {
        return text2
    }
    const index2 = languages.indexOf(text2.language)
    if (index2 < 0) {
        return text1
    }
    return index2 > index1 ? text1 : text2
}
