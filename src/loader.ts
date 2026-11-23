import { Store, Quad, NamedNode, DataFactory } from 'n3'
import { DATA_GRAPH, DCTERMS_PREDICATE_CONFORMS_TO, OWL_PREDICATE_IMPORTS, RDF_PREDICATE_TYPE, REFERENCE_GRAPH, SHACL_OBJECT_NODE_SHAPE, SHACL_PREDICATE_CLASS, SHACL_PREDICATE_TARGET_CLASS, SHAPES_GRAPH } from './shacl/namespace'
import { Config } from './config'
import { isURL } from './util'
import { ShaclShapeValidator } from './shacl'
import { SHACLStore } from './shacl/SHACLStore'
import { parseRdf, RDFAuthoring } from './rdf'


// cache external data in module scope (and not in Loader instance) to avoid requesting
// them multiple times, e.g. when more than one shacl-form element is on the page
// that import the same resources
const loadedURLCache: Record<string, Promise<string>> = {}
const loadedClassesCache: Record<string, Promise<string>> = {}

export class Loader {
    private config: Config
    private loadedExternalUrls: string[] = []
    private loadedClasses: string[] = []

    constructor(config: Config) {
        this.config = config
    }

    async loadGraphs() {
        // clear local caches
        this.loadedExternalUrls = []
        this.loadedClasses = []
        this.config.prefixes = {}

        const store = new SHACLStore()

        // 1. load shapes
        const shapesInput = this.config.attributes.shapes ? this.config.attributes.shapes : this.config.attributes.shapesUrl ? this.fetchRDF(this.config.attributes.shapesUrl) : '';
        if (shapesInput) {
            // 2. rdf validation of the shapes graph (syntactic pass)
            await this.importRDF(shapesInput, store, SHAPES_GRAPH);

            // 3. shapes shacl validation (semantic pass)
            if (this.config.attributes.skipShapeValidation === null) {
                const shaclValidator = new ShaclShapeValidator();
                const report = await shaclValidator.validate(store);
                if (!report.conforms) {
                    console.error('SHACL shapes validation report:', report);
                    const errorMessages = shaclValidator.formatReport(report);
                    throw new Error(`The provided SHACL shapes graph is not well-formed according to the SHACL-SHACL syntax checks:\n${errorMessages}`);
                }
            }
        }

        // 4. load values ---
        await this.importRDF(this.config.attributes.values ? this.config.attributes.values : this.config.attributes.valuesUrl ? this.fetchRDF(this.config.attributes.valuesUrl) : '', store, DATA_GRAPH);

        // if shapes graph is empty, but we have the following triples:
        // <valueSubject> a <uri> or <valueSubject> dcterms:conformsTo <uri>
        // or if we have data-shape-subject set on the form,
        // then try to load the referenced object(s) into the shapes graph
        if (store.countQuads(null, null, null, SHAPES_GRAPH) === 0 && this.config.attributes.valuesSubject) {
            const shapeCandidates = [
                // ...store.getObjects(this.config.attributes.valuesSubject, RDF_PREDICATE_TYPE, DATA_GRAPH),
                ...store.getObjects(this.config.attributes.valuesSubject, DCTERMS_PREDICATE_CONFORMS_TO, DATA_GRAPH)
            ]
            const promises: Promise<void>[] = []
            for (const uri of shapeCandidates) {
                const url = this.toURL(uri.value)
                if (url && this.loadedExternalUrls.indexOf(url) < 0) {
                    this.loadedExternalUrls.push(url)
                    promises.push(this.importRDF(this.fetchRDF(url), store, SHAPES_GRAPH))
                }
            }
            try {
                await Promise.allSettled(promises)
            } catch (e) {
                console.warn(e)
            }
        }

        this.distribute(store)
    }

    /**
     * Splits what was loaded into the three stores the form works with:
     * - shapes stay in the store handed to the shape registries;
     * - the data graph becomes the authored output graph;
     * - class instances and owl:imports content become read-only reference data.
     * An imported document that declares node shapes also stays in the shapes store,
     * because shapes may legitimately come from an import.
     */
    private distribute(store: SHACLStore) {
        const authoring = new RDFAuthoring(new Store(), this.config.valuesGraphId)
        const dataQuads = store.getQuads(null, null, null, DATA_GRAPH)
        authoring.loadExisting(dataQuads)
        store.removeQuads(dataQuads)

        const reference = new Store()
        for (const graph of store.getGraphs(null, null, null)) {
            if (graph.equals(SHAPES_GRAPH) || graph.termType === 'DefaultGraph') {
                continue
            }
            reference.addQuads(store.getQuads(null, null, null, graph))
            if (store.countQuads(null, RDF_PREDICATE_TYPE, SHACL_OBJECT_NODE_SHAPE, graph) === 0) {
                store.removeQuads(store.getQuads(null, null, null, graph))
            }
        }

        this.config.authoring = authoring
        this.config.referenceStore = reference
        this.config.store = store
    }
    
    async importRDF(input: string | Promise<string>, store: Store, graph?: NamedNode) {
        const parse = async (input: string) => {
            const dependencies: Promise<void>[] = []
            const parsed = await parseRdf(input).catch(error => {
                console.warn('failed parsing graph', graph, error.message)
                throw error
            })
            Object.assign(this.config.prefixes, parsed.prefixes)
            for (const quad of parsed.quads) {
                store.add(new Quad(quad.subject, quad.predicate, quad.object, graph))
                // check if this is an owl:imports predicate and try to load the url
                if (this.config.attributes.ignoreOwlImports === null && OWL_PREDICATE_IMPORTS.equals(quad.predicate)) {
                    const url = this.toURL(quad.object.value)
                    // import url only once
                    if (url && this.loadedExternalUrls.indexOf(url) < 0) {
                        this.loadedExternalUrls.push(url)
                        // import into separate graph
                        dependencies.push(this.importRDF(this.fetchRDF(url), store, DataFactory.namedNode(url)))
                    }
                }
                // check if this is an sh:class predicate and invoke class instance provider
                if (this.config.classInstanceProvider && (SHACL_PREDICATE_CLASS.equals(quad.predicate) || SHACL_PREDICATE_TARGET_CLASS.equals(quad.predicate))) {
                    const className = quad.object.value
                    // import class definitions only once
                    if (this.loadedClasses.indexOf(className) < 0) {
                        let promise: Promise<string>
                        // check if class is in module scope cache
                        if (className in loadedClassesCache) {
                            promise = loadedClassesCache[className]
                        } else {
                            promise = this.config.classInstanceProvider(className)
                            loadedClassesCache[className] = promise
                        }
                        this.loadedClasses.push(className)
                        dependencies.push(this.importRDF(promise, store, REFERENCE_GRAPH))
                    }
                }
            }
            try {
                await Promise.allSettled(dependencies)
            } catch (e) {
                console.warn(e)
            }
        }

        if (input instanceof Promise) {
            input = await input
        }
        if (input) {
            await parse(input)
        }
    }

    toURL(id: string): string | null {
        if (isURL(id)) {
            return id
        }
        if (this.config.prefixes) {
            const splitted = id.split(':')
            if (splitted.length === 2) {
                const prefix = this.config.prefixes[splitted[0]]
                if (prefix) {
                    // need to ignore type check. 'prefix' is a string and not a NamedNode<string> (seems to be a bug in n3 typings)
                    // @ts-ignore
                    id = id.replace(`${splitted[0]}:`, prefix)
                    if (isURL(id)) {
                        return id
                    }
                }
            }
        }
        return null
    }

    async fetchRDF(url: string): Promise<string> {
        // try to load from cache first
        if (url in loadedURLCache) {
            return loadedURLCache[url]
        }
        let proxiedURL = url
        // if we have a proxy configured, then load url via proxy
        if (this.config.attributes.proxy) {
            proxiedURL = this.config.attributes.proxy + encodeURIComponent(url)
        }
        const promise = fetch(proxiedURL, {
            headers: {
                'Accept': 'text/turtle, application/trig, application/n-triples, application/n-quads, text/n3, application/ld+json'
            },
        }).then(resp => resp.text())
        loadedURLCache[url] = promise
        return promise
    }
}
