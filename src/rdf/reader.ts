import { Literal, Term } from '@rdfjs/types'
import type { SHACLStore } from '../shacl/SHACLStore'

/** Transitional reader over a SHACLStore; folded into the store in the next sub-step. */
export class RdfReader {
    constructor(private readonly store: SHACLStore) {}

    getObjects(subject: Term, predicate: Term | string, graph: Term | string | null = null): Term[] {
        return this.store.getObjects(subject, predicate, graph)
    }

    getSingleObject(subject: Term, predicate: Term | string, graph: Term | string | null = null): Term | undefined {
        const objects = this.getObjects(subject, predicate, graph)
        if (objects.length > 1) {
            const predicateId = typeof predicate === 'string' ? predicate : predicate.value
            throw new Error(`Expected at most one object for predicate <${predicateId}>, but found ${objects.length}.`)
        }
        return objects[0]
    }

    getSingleLiteral(subject: Term, predicate: Term | string, graph: Term | string | null = null): Literal | undefined {
        const object = this.getSingleObject(subject, predicate, graph)
        if (!object) {
            return undefined
        }
        if (object.termType !== 'Literal') {
            const predicateId = typeof predicate === 'string' ? predicate : predicate.value
            throw new Error(`Expected a literal for predicate <${predicateId}>, but found ${object.termType}.`)
        }
        return object as Literal
    }

    readList(head: Term): Term[] {
        return this.lists[head.value] || []
    }

    get lists(): Record<string, Term[]> {
        return this.store.lists
    }
}
