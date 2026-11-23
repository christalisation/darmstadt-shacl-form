/**
 * Single source of vocabulary terms and graph names.
 *
 * Replaces the former src/constants.ts and src/shacl/vocabulary.ts, which
 * defined the same namespaces twice. Target-architecture step 1
 * (ARCHITECTURE.md section 13.4): shacl/namespace.ts.
 */
import { DataFactory } from "n3"

const { namedNode } = DataFactory

export const PREFIX_SHACL = 'http://www.w3.org/ns/shacl#'
export const PREFIX_DASH = 'http://datashapes.org/dash#'
export const PREFIX_XSD = 'http://www.w3.org/2001/XMLSchema#'
export const PREFIX_RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
export const PREFIX_RDFS = 'http://www.w3.org/2000/01/rdf-schema#'
export const PREFIX_SKOS = 'http://www.w3.org/2004/02/skos/core#'
export const PREFIX_OWL = 'http://www.w3.org/2002/07/owl#'
export const PREFIX_OA = 'http://www.w3.org/ns/oa#'
export const PREFIX_DCTERMS = 'http://purl.org/dc/terms/'
export const PREFIX_FOAF = 'http://xmlns.com/foaf/0.1/'

export const SHAPES_GRAPH = DataFactory.namedNode('loaded-shapes')
export const DATA_GRAPH = DataFactory.namedNode('loaded-data')
export const REFERENCE_GRAPH = DataFactory.namedNode('loaded-references')

export const RDF_PREDICATE_TYPE = DataFactory.namedNode(PREFIX_RDF + 'type')
export const DCTERMS_PREDICATE_CONFORMS_TO = DataFactory.namedNode(PREFIX_DCTERMS + 'conformsTo')
export const RDFS_PREDICATE_SUBCLASS_OF = DataFactory.namedNode(PREFIX_RDFS + 'subClassOf')
export const OWL_PREDICATE_IMPORTS = DataFactory.namedNode(PREFIX_OWL + 'imports')
export const SKOS_PREDICATE_BROADER = DataFactory.namedNode(PREFIX_SKOS + 'broader')
export const SKOS_PREDICATE_NARROWER = DataFactory.namedNode(PREFIX_SKOS + 'narrower')
export const SHACL_OBJECT_NODE_SHAPE = DataFactory.namedNode(PREFIX_SHACL + 'NodeShape')
export const SHACL_OBJECT_IRI = DataFactory.namedNode(PREFIX_SHACL + 'IRI')
export const SHACL_PREDICATE_PROPERTY = DataFactory.namedNode(PREFIX_SHACL + 'property')
export const SHACL_PREDICATE_CLASS = DataFactory.namedNode(PREFIX_SHACL + 'class')
export const SHACL_PREDICATE_NODE = DataFactory.namedNode(PREFIX_SHACL + 'node')
export const SHACL_PREDICATE_TARGET_CLASS = DataFactory.namedNode(PREFIX_SHACL + 'targetClass')
export const SHACL_PREDICATE_NODE_KIND = DataFactory.namedNode(PREFIX_SHACL + 'nodeKind')
export const XSD_DATATYPE_STRING =  DataFactory.namedNode(PREFIX_XSD + 'string')

// Grouped term constants (used by the SHACL parser).
export const RDF_VOCAB = {
    type: namedNode(`${PREFIX_RDF}type`),
    first: namedNode(`${PREFIX_RDF}first`),
    rest: namedNode(`${PREFIX_RDF}rest`),
    nil: namedNode(`${PREFIX_RDF}nil`),
} as const

export const RDFS_VOCAB = {
    label: namedNode(`${PREFIX_RDFS}label`),
    comment: namedNode(`${PREFIX_RDFS}comment`),
    subClassOf: namedNode(`${PREFIX_RDFS}subClassOf`),
    seeAlso: namedNode(`${PREFIX_RDFS}seeAlso`),
    isDefinedBy: namedNode(`${PREFIX_RDFS}isDefinedBy`),
} as const

/** Presentation hints that are not SHACL: DASH editor hints, Web Annotation style class. */
export const PRESENTATION_VOCAB = {
    singleLine: namedNode(`${PREFIX_DASH}singleLine`),
    readonly: namedNode(`${PREFIX_DASH}readonly`),
    styleClass: namedNode(`${PREFIX_OA}styleClass`),
} as const

export const SH = {
    NodeShape: namedNode(`${PREFIX_SHACL}NodeShape`),
    PropertyShape: namedNode(`${PREFIX_SHACL}PropertyShape`),
    property: namedNode(`${PREFIX_SHACL}property`),
    path: namedNode(`${PREFIX_SHACL}path`),
    name: namedNode(`${PREFIX_SHACL}name`),
    description: namedNode(`${PREFIX_SHACL}description`),
    message: namedNode(`${PREFIX_SHACL}message`),
    order: namedNode(`${PREFIX_SHACL}order`),
    group: namedNode(`${PREFIX_SHACL}group`),
    targetClass: namedNode(`${PREFIX_SHACL}targetClass`),
    targetNode: namedNode(`${PREFIX_SHACL}targetNode`),
    targetSubjectsOf: namedNode(`${PREFIX_SHACL}targetSubjectsOf`),
    targetObjectsOf: namedNode(`${PREFIX_SHACL}targetObjectsOf`),
    datatype: namedNode(`${PREFIX_SHACL}datatype`),
    nodeKind: namedNode(`${PREFIX_SHACL}nodeKind`),
    class: namedNode(`${PREFIX_SHACL}class`),
    node: namedNode(`${PREFIX_SHACL}node`),
    minCount: namedNode(`${PREFIX_SHACL}minCount`),
    maxCount: namedNode(`${PREFIX_SHACL}maxCount`),
    minExclusive: namedNode(`${PREFIX_SHACL}minExclusive`),
    minInclusive: namedNode(`${PREFIX_SHACL}minInclusive`),
    maxExclusive: namedNode(`${PREFIX_SHACL}maxExclusive`),
    maxInclusive: namedNode(`${PREFIX_SHACL}maxInclusive`),
    minLength: namedNode(`${PREFIX_SHACL}minLength`),
    maxLength: namedNode(`${PREFIX_SHACL}maxLength`),
    pattern: namedNode(`${PREFIX_SHACL}pattern`),
    flags: namedNode(`${PREFIX_SHACL}flags`),
    languageIn: namedNode(`${PREFIX_SHACL}languageIn`),
    uniqueLang: namedNode(`${PREFIX_SHACL}uniqueLang`),
    in: namedNode(`${PREFIX_SHACL}in`),
    defaultValue: namedNode(`${PREFIX_SHACL}defaultValue`),
    hasValue: namedNode(`${PREFIX_SHACL}hasValue`),
    equals: namedNode(`${PREFIX_SHACL}equals`),
    disjoint: namedNode(`${PREFIX_SHACL}disjoint`),
    lessThan: namedNode(`${PREFIX_SHACL}lessThan`),
    lessThanOrEquals: namedNode(`${PREFIX_SHACL}lessThanOrEquals`),
    not: namedNode(`${PREFIX_SHACL}not`),
    and: namedNode(`${PREFIX_SHACL}and`),
    or: namedNode(`${PREFIX_SHACL}or`),
    xone: namedNode(`${PREFIX_SHACL}xone`),
    qualifiedValueShape: namedNode(`${PREFIX_SHACL}qualifiedValueShape`),
    qualifiedMinCount: namedNode(`${PREFIX_SHACL}qualifiedMinCount`),
    qualifiedMaxCount: namedNode(`${PREFIX_SHACL}qualifiedMaxCount`),
    qualifiedValueShapesDisjoint: namedNode(`${PREFIX_SHACL}qualifiedValueShapesDisjoint`),
    closed: namedNode(`${PREFIX_SHACL}closed`),
    ignoredProperties: namedNode(`${PREFIX_SHACL}ignoredProperties`),
    alternativePath: namedNode(`${PREFIX_SHACL}alternativePath`),
    inversePath: namedNode(`${PREFIX_SHACL}inversePath`),
    zeroOrMorePath: namedNode(`${PREFIX_SHACL}zeroOrMorePath`),
    oneOrMorePath: namedNode(`${PREFIX_SHACL}oneOrMorePath`),
    zeroOrOnePath: namedNode(`${PREFIX_SHACL}zeroOrOnePath`),
} as const

export const SKOS_VOCAB = {
    prefLabel: namedNode(`${PREFIX_SKOS}prefLabel`),
    broader: namedNode(`${PREFIX_SKOS}broader`),
    narrower: namedNode(`${PREFIX_SKOS}narrower`),
} as const

export const FOAF_VOCAB = {
    name: namedNode(`${PREFIX_FOAF}name`),
} as const
