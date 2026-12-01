# Foundry IQ Playground

Explore the power of knowledge retrieval with Microsoft Foundry IQ. Compare retrieval strategies side by side, experiment with real-world and synthetic datasets, and see how different retrieval techniques impact relevance, quality, and performance.

[**Launch the playground →**](https://foundry-iq-demo-studio.azurewebsites.net)

[![Screenshot of Foundry IQ Demo Studio showing Agentic search on the Retail · Zava demo store, from a Live run. Question: My drill's power brick croaked seven weeks in. Do I get my money back? The What the model gets note reads BEFORE: Buried evidence. BEFORE, single-pass retrieval, ranks Unrelated battery case #1, Charging failure support case #2 and Current battery recall policy #3. AFTER, single-index agentic retrieval, shows an agentic plan in which Microsoft Retriever 1 issued 1 follow-up sub-query, then ranks Defective goods process #1 (rank 7 → 1) with "contact support for assessment with receipt, serial number and battery lot" and "not an automatic refund" highlighted in green, followed by Charging failure support case #2 and Battery warranty #3 (rank 8 → 3).](docs/images/readme-screenshot-agentic.png)](https://foundry-iq-demo-studio.azurewebsites.net)

**Agentic search.** For a shopper's refund question, BEFORE runs one hybrid (keyword and vector) search over the Zava support index. AFTER uses Foundry IQ agentic retrieval on the same index: Microsoft Retriever 1 reviews the first results and issues a follow-up sub-query, which moves the defective-goods policy from #7 to #1.

[![Screenshot of Foundry IQ Demo Studio showing Entity graph search on the Retail · Zava demo store, in Recorded Sample mode (captured 2026-11-25). Question: Which customer support case involves a production lot that current recall guidance says to isolate, and which incident affects that lot? The What the model gets note reads BEFORE: Missing connection. BEFORE, plain retrieval with hybrid search and the semantic ranker, lists separate passages: Current fictional guidance, B-17 incident and Battery bill of materials, with the reviewed evidence highlighted in green. AFTER, the Foundry IQ entity graph, draws the 1 returned row as 5 entities and 4 relationships: support case CASE-001 links to lot LOT-2407-A and product DRILL-1001, and recall policy POL-RECALL-v2 and incident INC-2026-017 both link to LOT-2407-A. Below the graph, its cited passages start with Assessment pending.](docs/images/readme-screenshot-graph.png)](https://foundry-iq-demo-studio.azurewebsites.net)

**Entity graph search.** BEFORE runs hybrid search with the semantic ranker, which returns the relevant facts as separate passages. AFTER queries the Foundry IQ entity graph, which returns one cited path row joining support case CASE-001 to lot LOT-2407-A, the lot that recall policy POL-RECALL-v2 applies to and incident INC-2026-017 affects; the Studio draws that row as a graph.

## What you can explore

| Retrieval mode | What it demonstrates |
| --- | --- |
| Keyword search | Full-text term matching with BM25, analyzers and synonyms |
| Vector search | Semantic similarity and conceptual matching |
| Hybrid search | Combining keyword and vector retrieval |
| Semantic ranking | Improved relevance through reranking |
| Filtered search with facets | Hybrid retrieval within store, stock, price or metadata filters |
| Scoring profiles | Business-driven relevance and boosting |
| Agentic retrieval | Query planning with model-issued follow-up searches |
| Graph-enhanced retrieval | Relationship-aware knowledge discovery |
| Topic-based retrieval | Discovery across themes and topics |
| Document layout extraction | Retrieving exact table rows from complex PDFs |
| Multimodal retrieval | Finding items from an image or a description |

## Datasets & languages

| Datasets | Languages |
| --- | --- |
| Retail · Zava demo store — synthetic products, support articles and a product manual | English, French, Spanish, Japanese, German |
| Retail · Product recalls — U.S. Consumer Product Safety Commission recall notices | English |
| Financial services — OCC and FDIC examination guidance, CFPB complaint narratives | English |
| Healthcare & life sciences — FDA drug labels, ICD-10-CM coding guidelines | English |
| Manufacturing — OSHA injury reports and standards, NIST operational technology guidance | English |
| Energy & utilities — DOE grid incident reports, FERC orders, EIA analysis | English |
| Retail · Fashion product images — a 3,000-product subset of the Kaggle Fashion Product Images (Small) catalog | English |

Multimodal retrieval is available on the Zava demo store and the fashion product images demo; the fashion demo covers filtered search, scoring profiles and multimodal retrieval only. In French, Spanish, Japanese and German, the Zava graph scenarios use the English graph. Sources and licenses are listed under [Data sources](https://foundry-iq-demo-studio.azurewebsites.net/about#data-sources).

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

## Getting started

1. Start with **Agentic search** in the Zava demo store, or choose another dataset or scenario.
2. Choose a sample query or enter your own.
3. Select **Search** to compare results side by side. Nothing runs automatically on page load.
4. Explore retrieval quality, citations, and performance.

No setup required for the hosted experience. To run it locally, see [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Resources

- [Foundry IQ documentation](https://learn.microsoft.com/azure/foundry/agents/concepts/what-is-foundry-iq)
- [Report an issue or suggest a scenario](https://github.com/farzad528/foundry-iq-demo/issues)

## License

[MIT](./LICENSE). Microsoft product artwork and embedded fonts keep their own terms; see [assets/PROVENANCE.md](assets/PROVENANCE.md).
