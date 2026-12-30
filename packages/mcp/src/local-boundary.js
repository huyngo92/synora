// Keep private, callable engine extensions out of the gateway's JSON control
// envelopes. Actual request bodies and user data variables are not scanned.
const privateKeys=new Set(['provider','providers','providerModule','providerPath','responseProvider','reportAdapter','rawContext','rawOutput','rawResult','rawRows','transactionProvider','transactionAdapter','accountProvider','authProvider','lifecycleProvider','evidenceProvider','privateAdapter','privateAdapters','privateProvider','privateProviders','adapterModule','adapterPath','onRawResult','onResult','resolveAccount','resolveDataset','resolveAuthProfile','beforeFlow','onCapture','includeHeaders','initialVars']);
export const hasLocalProviderOption=o=>o!==null&&typeof o==='object'&&Object.keys(o).some(k=>privateKeys.has(k));
