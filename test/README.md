# Test Suite Map

This directory intentionally stays small. Tests are grouped by layer or by
observable browser workflow rather than by source file under test.

For what each feature's tests assert, and what no test covers, see [`TEST_COVERAGE.md`](TEST_COVERAGE.md).

## Test Files

| File | Classification | Purpose |
| --- | --- | --- |
| `shacl-semantic-layer.test.ts` | unit; semantic/model | SHACL parser (`SHACLStore.parseNodeShape`, `parsePath`) and RDF list coverage for NodeShapes, PropertyShapes, constraints, paths, metadata, and RDF list extraction. |
| `shacl-store.test.ts` | unit; semantic/model; characterisation | `SHACLStore`: RDF lists (including `rdf:type` on list nodes and malformed lists), label language preference, shape discovery queries, shapes-graph validation (SHACL-SHACL) and its report formatting, and that derived data (lists, property groups, parsed shapes) follows added and removed quads, including the stream-based `removeMatches` / `deleteGraph`. |
| `package-exports.test.ts` | unit; packaging | Every explicit target of `package.json` `exports` exists (the `dist/` entries are only checked by shape, they come from the build) and each wildcard export matches at least one source file. Added when two exports were found pointing at files deleted by the `SHACLStore` refactoring. |
| `shape-layers.test.ts` | semantic/model; focused regression | `SHACLStore` queries, `FormGenerator` and root-selection coverage for root discovery, anonymous NodeShapes, broad NodeShape availability, value-only root availability, path parsing, labels, groups, and rendering-facing helpers. |
| `form-generator.test.ts` | semantic/model; focused regression; RML reproducibility | Form Shape projection coverage for datatype/cardinality/value constraints, descriptions/messages, nested `sh:node`, same-focus node-level `sh:node`, `sh:and`, anonymous branches, logical alternatives, target-derived value shapes, compatible node-shape discovery, cycles, and RML effective structures. `matchNodeLogicalBranches` (branches of a node-level `sh:or` an existing node has data for). |
| `branch-matching.test.ts` | DOM-level (happy-dom); characterisation | Which branch of a property-level or node-level `sh:or` a loaded value belongs to (node level: every branch with data is pre-checked, including a half-filled one; a branch with nothing to author keeps the older path; two branches sharing a path export both values when one editor is edited) (datatype, `sh:node` target class, `sh:class`, `sh:nodeKind sh:IRI`, untyped node with data), presentation hints (`dash:singleLine`, `dash:readonly`, `oa:styleClass`) and `sh:group`. Written before refactoring step 4 and unchanged by it. |
| `w3c-derived-form-fixtures.test.ts` | focused regression; semantic/model | W3C SHACL Core-derived fixtures for `maxExclusive`, `equals`, and `hasValue`, separating parser/projection/editor-adapter support from final validation support. |
| `node-logical-rdf.test.ts` | DOM-level (happy-dom); focused regression | RDF output and validation of node-level `sh:xone` (select) and `sh:or` (checkboxes: nothing enabled, one branch, several branches, a branch disabled again, fieldset and legend, no `editor` class). |
| `existing-values.test.ts` | DOM-level (happy-dom); focused regression | Loading an existing data graph: values on plain predicate paths and on `sh:alternativePath` branches survive a load/serialise round trip. |
| `node-reuse.test.ts` | DOM-level (happy-dom); focused regression | Reusing a node authored in the form (IRI and blank node, shape with and without `sh:targetClass`, plain and `sh:or` properties); loaded data that references one blank node twice. |
| `multiple-value-shapes.test.ts` | DOM-level (happy-dom); focused regression | Repeated property-level `sh:node` and `sh:and` author a single value node; warning for logical constraints the value editor cannot follow. |
| `open-defects.test.ts` | DOM-level (happy-dom); focused regression | Defects found by the 2026-11-13 audit: recursive shapes, the node shape chosen behind `sh:class`, cardinality and error location with `data-collapse`, decimal bounds and logical-branch matching in the legacy fallback. |
| `rdf-authoring.test.ts` | unit (no DOM) | The `RDFAuthoring` engine: identifier allocation, save with managed predicates, ownership, deletion with cascade and unlinking, rename, listing, preview on a clone, subscriptions. |
| `authoring-engine-form.test.ts` | DOM-level (happy-dom); focused regression | What the engine changes for the user: nodes of a removed instance are forgotten, loaded resources are exported and validated, unmanaged triples survive an edit, removed values disappear, untyped nested nodes are bound, a saved root is registered with its owned resource. |
| `instance-list.test.ts` | DOM-level (happy-dom); focused regression | The instance list: one section per root shape, saving returns to the list, reopening keeps identity, instances refer to each other in any order, deletion through an inline panel (node only, or node and nested nodes) with unlinking, loaded instances are listed and exported, one is edited without touching the others, a blank node label as `data-values-subject` is refused. |
| `node-identity.test.ts` | DOM-level (happy-dom) | Node identity: type caption, default namespace and added namespaces (validation, Turtle prefix), per-node namespace select, blank-node toggle according to `sh:nodeKind`, creation from `sh:targetNode` with a locked IRI. |
| `rml-reload.test.ts` | DOM-level (happy-dom); RML reproducibility | Reloading a hand-written RML mapping, untyped and typed: every part comes back, the five nested nodes are rendered (not only kept), and only the string form of `rml:source` is reported as not shown. |
| `rml-adapted.test.ts` | unit + DOM-level (happy-dom); RML reproducibility | `rml/core-io-adapted.ttl` differs from `rml/core-io.ttl` by exactly the retired `rml:NonAssertedTriplesMap` target and the documented `sh:name` / `sh:order` hints; the three-file fixtures and `core-io.ttl` are the same graph; the form passes SHACL-SHACL, shows the TriplesMap fields in reading order, orders every field of the root and nested shapes, and types a TriplesMap with `rml:TriplesMap` only. |
| `support/dom-form.ts` | test helper | Shared setup and interaction helpers for the DOM-level tests. |
| `browser-smoke.mjs` | browser smoke; runtime regression | Generic browser workflow coverage for rendering, nested property-level `sh:node`, generated/editable node IDs, blank node display, alternative paths, unavailable alternative branches, reuse compatibility, multiple roots, validation, and serialization. |
| `rml-browser-smoke.mjs` | RML browser smoke; reproducibility fixture | End-to-end RML demo coverage using the three active RML fixtures (with `data-ignore-owl-imports`, as in the demo), including SubjectMap/ObjectMap flows, PredicateObjectMap, RefObjectMap, Join/JoinCondition, node reuse, lazy logical option instantiation, RelativePathSource, validation, and exported Turtle structure. |

## Fixture Classification

| Fixture | Classification | Notes |
| --- | --- | --- |
| `rml/core-authoring.ttl` | reproducibility fixture; pinned external material with one documented change | Active RML test/demo input. Provenance is documented in `docs/rml-fixture-provenance.md`. |
| `rml/io.ttl` | reproducibility fixture; pinned external material | Active RML test/demo input. Declares `owl:imports` of the upstream Core shapes, hence `data-ignore-owl-imports`. |
| `rml/core-io.ttl`, `rml/core-io-adapted.ttl` | single-file RML Core + IO | `core-io.ttl` is the same graph as the three files; `core-io-adapted.ttl` adds the DD-001 typing change and form hints and is what `rml/index.html` loads (see `docs/rml-fixture-provenance.md`). |
| `rml/authoring-overlay.ttl` | locally authored regression/demo fixture | Thesis authoring profile loaded after the two files above; not an upstream SHACL claim. |
| `evaluation/suites/**` | authoring test cases | Executed by the Storybook Vitest project (`npm run test:stories`). |
| `evaluation-old/**` | previous evaluation fixtures and stories | Not loaded by Storybook. `evaluation-old/test-defs/rml.ts` and its fixtures are still used by `scripts/verify-rml.mjs`. |
| `demo/*.ttl`, `demo/theme-*.html`, `demo/index.html` | demo-only; inherited upstream/Darmstadt material | Retained for compatibility and provenance. They are not the thesis RML reproducibility fixtures. |

## Deliberate Non-Coverage

The following are known limitations and should not receive passing tests that
imply the behaviour exists:

- general required single-valued node replace/relink;
- root clear/reset;
- independent focus-node editing for value-only root NodeShapes;
- generic same-path PropertyShape merging.

Overlap between semantic tests and browser smoke tests is intentional when they
exercise different layers or observables. For example, Form Shape projection of
an alternative path and browser authoring of the selected predicate are kept as
separate evidence.
