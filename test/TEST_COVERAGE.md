# Test coverage inventory

Written on 2026-11-29 for the code freeze (branch `main`, commit `0ed3013`). It answers one question: **which feature is checked by which automated test, and what is not checked.** [`README.md`](README.md) stays the index of the test files; this file is organised by feature.

## Method and limits

- Counts come from a real run: `npx vitest run --project=unit --reporter=json` gave 19 files, 239 tests, 239 passed, 0 failed, 0 skipped. The stories (3) and the two smoke scripts were run separately (see "Other automated checks").
- The "what is asserted" column comes from the test titles and the comments in the test sources, plus the assertion messages of the two smoke scripts. **Not every test body was read line by line.** A row says what the test claims to check, not that nothing else is checked.
- A "gap" means **no test mentioning the construct was found** (search in `test/` and `evaluation/`). It does not mean the feature is broken, and it does not mean the feature works.
- Two shape-level tests are indirect: `rml-adapted.test.ts` and `form-generator.test.ts` load the whole RML shapes, so every construct of those files is parsed there, but only what the tests assert is checked.
- `open-defects.test.ts` kept its name, but none of its tests is registered with `it.fails` any more (verified by search: the string only appears in its header comment). They assert the desired behaviour and pass.

## Layers

| Layer | Where | Tests |
| --- | --- | --- |
| Unit, no DOM | `shacl-store`, `shacl-semantic-layer`, `shape-layers`, `form-generator`, `rdf-authoring`, `package-exports`, parts of `rml-adapted` and `w3c-derived-form-fixtures` | the shapes graph, the compiled form model, the authoring engine |
| DOM level (happy-dom) | `branch-matching`, `node-logical-rdf`, `existing-values`, `node-reuse`, `multiple-value-shapes`, `open-defects`, `authoring-engine-form`, `instance-list`, `node-identity`, `rml-reload`, `shape-sources`, parts of `rml-adapted` | the form built from shapes, interaction, serialisation, validation |
| Storybook stories | `evaluation/stories/suites/shacl-core/property/minCount-001.stories.ts` | W3C case `minCount-001`: `create-valid`, `create-missing`, `edit-preserve` |
| Browser smoke | `test/browser-smoke.mjs`, `test/rml-browser-smoke.mjs` | the built page in Chrome (puppeteer-core): 30 and 83 assertion calls |
| RML execution | `scripts/verify-rml.mjs` (`npm run verify:rml`) | RMLMapper 8.0.0 on the form output, **one** case (`RMLTC0001a-JSON`) |

## Feature inventory

| Feature | Test file(s) | What is asserted |
| --- | --- | --- |
| **Shapes graph** | | |
| RDF lists, labels (language order), shape discovery, derived data after `addQuad` / `removeQuad`, validation of the shapes graph (SHACL-SHACL) | `shacl-store` (24) | list reading including `rdf:type` on list nodes and malformed lists; `sh:name` before `rdfs:label`; discovery by `sh:targetClass`, `sh:targetObjectsOf`, `rdfs:subClassOf` (with a cycle); the parsed-shape cache is invalidated on change; a bad shapes graph is rejected with a readable report |
| Parsing of node and property shapes, constraints, paths, metadata | `shacl-semantic-layer` (3), `shape-layers` (15) | targets, constraints, groups, labels, simple / alternative / sequence / inverse / quantified paths; roots from explicit configuration, from `rdf:type` of the data, from `dcterms:conformsTo` |
| **Form model** (compiled from shapes) | | |
| Projection of datatype, cardinality, value constraints, messages, descriptions | `form-generator` (40) | `sh:datatype`, `sh:minCount`/`sh:maxCount`, `sh:in`, `sh:pattern`, `sh:minLength`, `sh:message` kept as metadata and in the report; `rdfs:seeAlso`, `rdfs:isDefinedBy`, `sh:targetNode` exposed |
| `sh:node`, `sh:and`, `sh:or`, `sh:xone`, alternative paths | `form-generator`, `multiple-value-shapes` (3) | effective properties of `sh:and` and of every `sh:node` value (cycles handled); logical alternatives kept explicit; one value node for repeated `sh:node` / `sh:and`; a warning when a logical constraint cannot be followed |
| RML shapes (`rml/core-io*.ttl`) | `form-generator` (12 titles that name RML), `rml-adapted` (18), `rml-reload` (2) | effective properties of PredicateObjectMap, RefObjectMap, ChildMap, LogicalSource, Join; the adapted file differs from the original only by the documented changes; 12 shapes list their fields in `sh:order`; an authored TriplesMap gets `rml:TriplesMap` only; a hand-written mapping, typed or not, reloads completely |
| **Authoring in the form** | | |
| Instance list: create, save, reopen, delete (with or without nested nodes), links between instances | `instance-list` (11) | list of shapes; identity kept on reopening; mutual references whatever the creation order; deletion removes links; cancel keeps the instance; "Delete node and nested nodes" versus "Delete node only"; loaded instances listed, one edited, the others and unmanaged data untouched |
| Node identity | `node-identity` (15) | IRI / blank node toggle by `sh:nodeKind`; namespace rewriting and added namespaces (validation, Turtle prefix); node named by `sh:targetNode`; the `rdf:type` chip |
| Reuse of an existing node | `node-reuse` (7) | IRI and blank node, with and without `sh:targetClass`, through `sh:or`; a loaded blank node referenced twice is preserved |
| Node-level `sh:or` / `sh:xone` | `node-logical-rdf` (10), `branch-matching` (7 of 13) | `sh:xone`: select, RDF and validity of each branch; `sh:or`: checkboxes (fieldset, legend, no `editor` class); nothing enabled; one, two, several branches; disabling a branch drops its triples; pre-check from loaded data, half-filled branch, shared path |
| Property-level `sh:or` and `sh:alternativePath` | `branch-matching` (4), `existing-values` (2), smoke scripts | branch chosen from a loaded value (datatype, class, `sh:node` target class, `sh:nodeKind`); predicate kept for a value loaded on an alternative-path branch; add menu actions, reuse in a branch, selected-path serialisation |
| Presentation hints, groups, shape sources | `branch-matching` (2), `shape-sources` (3) | `dash:singleLine`, `dash:readonly`, `oa:styleClass`; grouped property inside its group; `data-show-shape-sources` |
| **RDFAuthoring engine** | | |
| Identifier allocation, save, delete, rename, reading, notifications, named graph | `rdf-authoring` (22) | readable unique IRIs, blank nodes; only managed predicates replaced; ownership and nested cascade; refusal of a used identifier; preview on a copy; subscribers notified; writes into the configured graph |
| Engine seen through the form | `authoring-engine-form` (8) | loaded resources exported and validated; data outside the shape kept on edit; removed value dropped; untyped nested node bound; a node of another class not bound; a shape violation makes the report fail |
| **Regression of audited defects** | `open-defects` (10) | recursive shapes render (4 cases); shape chosen behind `sh:class` (2); `sh:maxCount` with `data-collapse`; error location in the collapse wrapper; decimal bounds; logical branch matched when any property has a value |
| **Packaging** | `package-exports` (30) | every export target exists; wildcards match a source file |
| **W3C-derived cases** | `w3c-derived-form-fixtures` (3), story `minCount-001` (3) | `maxExclusive-001`, `equals-001`, `hasValue-001` at model / editor-adapter level; `minCount-001` end to end (isomorphic output, no `sh:targetNode` leak, validation result, edit keeps data) |
| **Browser smoke** | `browser-smoke.mjs`, `rml-browser-smoke.mjs` | generic: labels, nested `sh:node`, readable and custom IRIs, blank node display, alternative-path menu, reuse, SHACL validation before and after input, Turtle export. RML: the TriplesMap, SubjectMap, ObjectMap, RefObjectMap, ChildMap, Join, LogicalSource, Source fields; labels of `sh:or` branches; an acceptance mapping (image JSON) typed, linked, exported and valid |

## Gaps

### Relative to the constructs of `rml/core-io-adapted.ttl`

Occurrences counted in the file with `grep`; "tests" is the result of a search in `test/*.ts`.

| Construct (occurrences) | Tests | Gap |
| --- | --- | --- |
| `sh:message` (79) | `form-generator`: kept as metadata and in the final report | **not asserted in the browser**: no assertion that the message appears next to the field |
| `sh:nodeKind` (46) | `node-identity` (toggle) | covered for the identity toggle; the constraint on a loaded literal or IRI value is not isolated |
| `sh:order` (35) | `rml-adapted`, `branch-matching` | covered |
| `sh:targetSubjectsOf` (30) | none names it; only exercised by loading the RML shapes | **no assertion on root choice by `sh:targetSubjectsOf`** |
| `sh:minCount` / `sh:maxCount` (29 / 26) | many files, `minCount-001` story | `sh:maxCount` is asserted only at model level and with `data-collapse`; no test that "add" disappears at the limit for a plain literal property (not checked) |
| `sh:targetObjectsOf` (23), `sh:targetClass` (22) | `form-generator`, `shacl-store`, `shape-layers` | covered at model level |
| `sh:node` (12), `sh:and` (12) | `form-generator`, `multiple-value-shapes`, smoke | covered |
| `sh:alternativePath` (9) | `form-generator`, `existing-values`, `shape-layers`, smoke | covered; a node-valued branch combined with reuse is covered by the generic smoke only |
| `sh:in` (8) | projection tests only | **no test that the form offers the listed values** (not found) |
| `sh:datatype` (5), `sh:pattern` (2) | projection tests | **no test that an invalid value is flagged in the form** |
| `sh:or` (3) | node level: DD-002 tests; property level: `branch-matching`, smoke | covered; several branches at property level is a scope limitation (L7) |
| `sh:not` (1), `sh:group` (1), `sh:class` (1) | `shacl-semantic-layer` (parse), `branch-matching`, `open-defects` | `sh:not` is ignored by design; the rest is covered |
| `sh:defaultValue` (1) | none | **gap** |

**Execution of the output.** The only test that runs the form output through RMLMapper is `verify:rml`, on `RMLTC0001a-JSON`. Whether a form-authored mapping produces the expected RDF for the other RML test cases is **not checked yet**: this is the RML harness, not started. The acceptance mapping of the smoke test is checked textually and by the internal SHACL validation, not by RMLMapper.

### Relative to the W3C SHACL test cases in scope

There is no fixed list yet (TODO phase A). The only list is the one used by `tests-shacl-authoring/tools/capture-screenshots.mjs`: 20 cases plus 7 adapted variants. It is used here as a **provisional reference**.

| Case | Automated check |
| --- | --- |
| `minCount-001` | story suite (3 stories) |
| `maxExclusive-001`, `equals-001`, `hasValue-001` (not in the 20) | `w3c-derived-form-fixtures`, model and adapter level |
| `and-001`, `or-001` | not run as such: `shape-layers` and `node-logical-rdf` contain shapes written from them (their comments say "Based on W3C node/and-001" and "node/or-001") |
| the 16 others (`maxCount-001`, `nodeKind-001`, `datatype-001`, `pattern-001`, `in-001`, `class-001`, `property-class-001`, `property-001`, `node-001`, `xone-001`, `not-001`, `path-alternativePath-001`, `message-001`, `targetClass-001`, `targetSubjectsOf-001`, `targetObjectsOf-001`, `target-multipleTargets-001`) and the 7 adapted variants | **no automated test refers to them by name**; they exist as screenshots (create, valid, invalid states) only |

## Other automated checks run for this inventory

| Command | Result on 2026-11-29 |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npx vitest run --project=unit` | 19 files, 239 passed |
| `npx vitest run --project=storybook` | 3 passed |
| `node test/browser-smoke.mjs`, `node test/rml-browser-smoke.mjs` | both print "passed"; the 404 they logged was `/favicon.ico` of the demo page, fixed in `08cbd8f` |
| `npm run verify:rml` | `RMLTC0001a-JSON` pass |
| `npm run build` | exit 0 |
