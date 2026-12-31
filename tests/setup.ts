// Keep the suite off the LAN: tests that exercise quote-mcp, holdings-mcp, or corpus-mcp lookups
// point these at local stubs themselves.
process.env.QUOTE_BASE = "off";
process.env.HOLDINGS_BASE = "off";
process.env.CORPUS_BASE = "off";
delete process.env.IASP_URL;
delete process.env.IASP_PUBLIC_URL;
// Ghost renders default to footnotes; a developer's IASP_GHOST_CSL must not change what the tests expect.
delete process.env.IASP_GHOST_CSL;
// Term links in rendered output use this base; a test that needs them left out deletes it.
process.env.TERMINOLOGY_PUBLIC_URL = "https://vocabulary.example.org";
// No test may reach a real site; those about pieces run a site of their own.
delete process.env.PUBLISHER_SITES;
delete process.env.PUBLISHER_KEYS;
