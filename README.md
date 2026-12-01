# Foundry IQ Playground

Explore the power of knowledge retrieval with Microsoft Foundry IQ. Compare retrieval strategies side by side, experiment with real-world and synthetic datasets, and see how different retrieval techniques impact relevance, quality, and performance.

[**Launch the playground →**](https://foundry-iq-demo-studio.azurewebsites.net)

[![Foundry IQ agentic search on the synthetic Zava demo store, from a recorded Live run. Question: My drill's power brick croaked seven weeks in. Do I get my money back? BEFORE, single-pass hybrid retrieval: the top 3 are an unrelated water-damage case, a similar charging-failure case and the battery recall policy; the defective goods process that answers the question is buried at #7. AFTER, agentic retrieval with Microsoft Retriever 1, which issued one follow-up sub-query: the defective goods process is #1, up from #7 (contact support for assessment with receipt, serial number and battery lot; not an automatic refund), and the battery warranty rises from #8 to #3.](docs/images/readme-hero-agentic.png)](https://foundry-iq-demo-studio.azurewebsites.net)

Entity graph search connects facts that plain retrieval returns as separate passages:

[![Foundry IQ entity graph search on the synthetic Zava demo store, from a recorded Live run. Question: Which customer support case involves a production lot that current recall guidance says to isolate, and which incident affects that lot? BEFORE, source-document retrieval: 5 separate passages, with the recall guidance at #1, the B-17 incident at #2 and the support case only at #5; the pieces are there but nothing joins them. AFTER, the Foundry IQ entity graph: one cited row joins support case CASE-001 to lot LOT-2407-A, which recall guidance POL-RECALL-v2 says to isolate and incident INC-2026-017 affects; the case also involves drill DRILL-1001. The graph is drawn from the 1 row Foundry IQ returned: 5 entities and 4 relationships.](docs/images/readme-hero-graph.png)](https://foundry-iq-demo-studio.azurewebsites.net)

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
