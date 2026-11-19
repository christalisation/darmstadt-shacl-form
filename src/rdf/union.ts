import { Quad, Store, Term } from 'n3'
import { termKey } from './term'

/**
 * The read-only queries the form needs to look things up across stores.
 *
 * The form keeps three stores apart (shapes, authored data, reference data) but
 * a few lookups, such as the label of a linked node or the instances of a class,
 * must see all of them.
 */
export interface QuadSource {
    getQuads(subject: any, predicate: any, object: any, graph: any): Quad[]
    countQuads(subject: any, predicate: any, object: any, graph: any): number
    getObjects(subject: any, predicate: any, graph: any): Term[]
    getSubjects(predicate: any, object: any, graph: any): Term[]
}

export class UnionQuadSource implements QuadSource {
    constructor(private readonly sources: () => Store[]) {}

    getQuads(subject: any, predicate: any, object: any, graph: any): Quad[] {
        return this.sources().flatMap(source => source.getQuads(subject, predicate, object, graph))
    }

    countQuads(subject: any, predicate: any, object: any, graph: any): number {
        return this.sources().reduce((count, source) => count + source.countQuads(subject, predicate, object, graph), 0)
    }

    getObjects(subject: any, predicate: any, graph: any): Term[] {
        return this.unique(this.sources().flatMap(source => source.getObjects(subject, predicate, graph)))
    }

    getSubjects(predicate: any, object: any, graph: any): Term[] {
        return this.unique(this.sources().flatMap(source => source.getSubjects(predicate, object, graph)))
    }

    private unique(terms: Term[]): Term[] {
        return [...new Map(terms.map(term => [termKey(term), term])).values()]
    }
}
