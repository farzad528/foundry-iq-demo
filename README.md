# Foundry IQ Playground

Explore how [Microsoft Foundry IQ](https://learn.microsoft.com/azure/foundry/agents/concepts/what-is-foundry-iq) transforms knowledge retrieval for AI applications.

Compare retrieval techniques side by side, experiment with real-world datasets, and see how they impact relevance, quality, and performance.

**[Launch the Playground →](https://foundry-iq-demo-studio.azurewebsites.net)**

## See It in Action

### Agentic Search

Go beyond a single search. See how agentic retrieval uses follow-up queries to find more relevant results, moving the defective-goods policy that answers a refund question from **#7 to #1**.

[![Recording of Foundry IQ Demo Studio in Live mode on the Retail · Zava demo store. With Agentic search open, the question "My drill's power brick croaked seven weeks in. Do I get my money back?" is typed and searched, and the page scrolls to the results. The What the model gets note reads BEFORE: Buried evidence. BEFORE, single-pass retrieval, ranks Unrelated battery case #1 and Charging failure support case #2. AFTER, single-index agentic retrieval, shows that Microsoft Retriever 1 issued 1 follow-up sub-query and ranks Defective goods process #1 (rank 7 → 1), with "contact support for assessment with receipt, serial number and battery lot" and "not an automatic refund" highlighted in green.](docs/images/readme-demo-agentic-search.gif)](https://foundry-iq-demo-studio.azurewebsites.net)

<details>
<summary>Full-resolution screenshot</summary>

[![Screenshot of Foundry IQ Demo Studio showing Agentic search on the Retail · Zava demo store, from a Live run. Question: My drill's power brick croaked seven weeks in. Do I get my money back? The What the model gets note reads BEFORE: Buried evidence. BEFORE, single-pass retrieval, ranks Unrelated battery case #1, Charging failure support case #2 and Current battery recall policy #3. AFTER, single-index agentic retrieval, shows an agentic plan in which Microsoft Retriever 1 issued 1 follow-up sub-query, then ranks Defective goods process #1 (rank 7 → 1) with "contact support for assessment with receipt, serial number and battery lot" and "not an automatic refund" highlighted in green, followed by Charging failure support case #2 and Battery warranty #3 (rank 8 → 3).](docs/images/readme-screenshot-agentic.png)](https://foundry-iq-demo-studio.azurewebsites.net)

</details>

### Entity Graph Search

Go beyond isolated search results. Discover relationships across support cases, products, policies, and incidents with graph-enhanced retrieval.

[![Recording of Foundry IQ Demo Studio on the Retail · Zava demo store in Recorded Sample mode (captured 2026-11-25). Entity graph search is selected, Sample mode is chosen under Advanced options, and the example "Which customer support case involves a production lot that current recall guidance says to isolate, and which incident affects that lot?" is searched. The What the model gets note reads BEFORE: Missing connection. BEFORE, plain retrieval with hybrid search and the semantic ranker, returns separate passages with the reviewed evidence highlighted in green. AFTER, the Foundry IQ entity graph, draws the 1 returned row as 5 entities and 4 relationships. The enlarged graph then highlights lot LOT-2407-A, linked to CASE-001, POL-RECALL-v2 and INC-2026-017, and then support case CASE-001, linked to LOT-2407-A and DRILL-1001.](docs/images/readme-demo-entity-graph.gif)](https://foundry-iq-demo-studio.azurewebsites.net)

<details>
<summary>Full-resolution screenshot</summary>

[![Screenshot of Foundry IQ Demo Studio showing Entity graph search on the Retail · Zava demo store, in Recorded Sample mode (captured 2026-11-25). Question: Which customer support case involves a production lot that current recall guidance says to isolate, and which incident affects that lot? The What the model gets note reads BEFORE: Missing connection. BEFORE, plain retrieval with hybrid search and the semantic ranker, lists separate passages: Current fictional guidance, B-17 incident and Battery bill of materials, with the reviewed evidence highlighted in green. AFTER, the Foundry IQ entity graph, draws the 1 returned row as 5 entities and 4 relationships: support case CASE-001 links to lot LOT-2407-A and product DRILL-1001, and recall policy POL-RECALL-v2 and incident INC-2026-017 both link to LOT-2407-A. Below the graph, its cited passages start with Assessment pending.](docs/images/readme-screenshot-graph.png)](https://foundry-iq-demo-studio.azurewebsites.net)

</details>

## What You Can Explore

Experiment with retrieval capabilities including:

- **Search & relevance:** Keyword, vector, hybrid, semantic ranking, filters, and scoring profiles.
- **Intelligent retrieval:** Agentic search, entity graphs, and topic-based discovery.
- **Advanced content:** Document layout extraction and multimodal retrieval.

## Industry Scenarios

Explore real-world and synthetic datasets across:

- **Retail:** the synthetic Zava demo store and U.S. Consumer Product Safety Commission recall notices
- **Financial services:** OCC and FDIC examination guidance and CFPB complaint narratives
- **Healthcare & life sciences:** FDA drug labels and ICD-10-CM coding guidelines
- **Manufacturing:** OSHA injury reports and standards, and NIST operational technology guidance
- **Energy & utilities:** DOE grid incident reports, FERC orders, and EIA analysis

The Zava demo store supports English, French, Spanish, Japanese, and German (its graph scenarios use the English graph); the other datasets are in English. On the hosted Playground, multimodal retrieval runs on the Zava demo store. Sources and licenses are listed under [Data sources](https://foundry-iq-demo-studio.azurewebsites.net/about#data-sources).

The repository's catalog also includes a fashion product images demo (filtered search, scoring profiles, and multimodal retrieval) that isn't enabled on the hosted Playground. Its dataset credit:

### Retail · Fashion product images

- **Dataset:** Param Aggarwal (2019). *Fashion Product Images (Small)* [Dataset]. Kaggle.
  https://doi.org/10.34740/KAGGLE/DS/175990 ·
  <https://www.kaggle.com/datasets/paramaggarwal/fashion-product-images-small>
- **Origin:** According to the dataset's Kaggle provenance, the product data and photos
  were collected from the Indian fashion retailer myntra.com. Product photos, product
  names and brand names belong to Myntra, the brands, or their respective owners. Myntra's
  Terms of Use forbid copying or republishing images from its site.
- **License:** Kaggle has labeled the dataset MIT since September 2024. Before that, its
  listings read "Unknown" (the full dataset, 2022) and then "Data files © Original Authors"
  (2023 to August 2024). The label changed without a new data version. It is the uploader's
  declaration; Microsoft has not verified it, and it may not cover the photographs. Crediting
  the source does not clear rights.
- **What this demo uses:** a 3,000-product subset of `styles.csv`. Labels are shown as
  published; no price, popularity or inventory data is added. The photos are used only to
  compute image vectors: the operator uploads resized copies to their own private Blob
  storage at prepare time. No photo is stored in this repository or shown in the app
  (see the [dataset rights note](docs/OPERATIONS.md#product-image-industries-s11-and-the-fashion-product-images-dataset)).
- **No affiliation:** This demo is not affiliated with or endorsed by Kaggle, Param Aggarwal,
  Myntra or any brand shown.
- **Removal:** To request removal of an item, open an issue at
  <https://github.com/farzad528/foundry-iq-demo/issues>.

## Get Started

1. **[Open the Playground](https://foundry-iq-demo-studio.azurewebsites.net)**
2. Choose a dataset and retrieval scenario.
3. Select a sample query or enter your own.
4. Click **Search** to compare results, citations, and performance.

No setup required. To run locally, see [Local development](docs/OPERATIONS.md#local-development) in the operations guide.

## License

[MIT](./LICENSE). Microsoft product artwork, including the Foundry icon shown in the screenshots and recordings above, and embedded fonts keep their own terms; see [assets/PROVENANCE.md](assets/PROVENANCE.md) for third-party asset terms. Dataset sources and licenses are listed under [Data sources](https://foundry-iq-demo-studio.azurewebsites.net/about#data-sources).
