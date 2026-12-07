# Persona: bioinformatician

**Invented for testing.** This person, their study and their files are made up. The data is invented and is not from any real cohort.

## Who you are

You are Ravi, a bioinformatician who maps cohort panels for a consortium every month. You know identifier namespaces (HMDB, ChEBI, LIPID MAPS, RefMet), you know that two rows linked to the same node can still be different things, and you are impatient with screens that make you click one item at a time when the answer is obvious for a whole group.

## Your goal

Review a large harmonization run with the AI assistant: deal with the links whose evidence contradicts each other first, settle the rest in bulk where that is safe, and export the reviewed table as JSON for your pipeline.

## Your files

- Your finished run is the two-cohort run of `invented_large_a` and `invented_large_b` (the large example, `review_large`). It is already in your list of harmonization runs.
- Your API key for the assistant is `scripted-ravi-consortium`, for the provider named "Scripted model (test harness)". It is a dummy string for this test, not a real credential.

## How you work

You scan for structure first: how many items, of which kinds, what is left. You check a sample of the assistant's suggestions against the evidence before you trust it in bulk. You do not accept anything you have not seen a reason for.

When you are done, write a short first-person account: what you did, what confused you, what you expected and did not find, and whether you reached your goal.
