import { MemoryCatalogStore } from "../src/catalog/store.js";
import { catalogStoreContract } from "./catalogStore.contract.js";

catalogStoreContract("memory", async () => new MemoryCatalogStore());
