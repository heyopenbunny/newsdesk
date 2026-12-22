// Candidate feeds for languages beyond English and Hindi. Trusted sources only: BBC World Service,
// DW and France 24 language services, plus long-established national newspapers and broadcasters.
// Like feeds/candidates.mjs these are NOT trusted as-is: scripts/validate-feeds.mjs fetches each
// one, falls back to the publisher homepage's advertised feeds, and keeps only fresh, valid ones.

const P = (publisher, home, lang, country, feeds) =>
  feeds.map(([category, url]) => ({ publisher, home, lang, country, category, url }));

export const candidatesIntl = [
  // ───────── Bengali ─────────
  ...P('BBC Bangla', 'https://www.bbc.com/bengali', 'bn', 'GB', [['top', 'https://feeds.bbci.co.uk/bengali/rss.xml']]),
  ...P('Anandabazar Patrika', 'https://www.anandabazar.com', 'bn', 'IN', [['top', 'https://www.anandabazar.com/rss/latest-news']]),
  ...P('Prothom Alo', 'https://www.prothomalo.com', 'bn', 'BD', [['top', 'https://www.prothomalo.com/feed/']]),
  ...P('DW Bangla', 'https://www.dw.com/bn', 'bn', 'DE', [['world', 'https://rss.dw.com/rdf/rss-ben-all']]),
  ...P('Sangbad Pratidin', 'https://www.sangbadpratidin.in', 'bn', 'IN', [['top', 'https://www.sangbadpratidin.in/feed/']]),
  ...P('ABP Ananda', 'https://bengali.abplive.com', 'bn', 'IN', [['top', 'https://bengali.abplive.com/home/feed']]),
  ...P('Eisamay', 'https://eisamay.com', 'bn', 'IN', [['top', 'https://eisamay.com/rssfeedsdefault.cms']]),
  ...P('Bartaman', 'https://bartamanpatrika.com', 'bn', 'IN', [['top', 'https://bartamanpatrika.com/rss']]),
  ...P('The Daily Ittefaq', 'https://www.ittefaq.com.bd', 'bn', 'BD', [['top', 'https://www.ittefaq.com.bd/rss.xml']]),

  // ───────── Tamil ─────────
  ...P('BBC Tamil', 'https://www.bbc.com/tamil', 'ta', 'GB', [['top', 'https://feeds.bbci.co.uk/tamil/rss.xml']]),
  ...P('Hindu Tamil Thisai', 'https://www.hindutamil.in', 'ta', 'IN', [['top', 'https://www.hindutamil.in/rss/latest-news.xml']]),
  ...P('Dinamani', 'https://www.dinamani.com', 'ta', 'IN', [['top', 'https://www.dinamani.com/stories.rss']]),
  ...P('Dinamalar', 'https://www.dinamalar.com', 'ta', 'IN', [['top', 'https://www.dinamalar.com/rss_feed.asp']]),
  ...P('Puthiya Thalaimurai', 'https://www.puthiyathalaimurai.com', 'ta', 'IN', [['top', 'https://www.puthiyathalaimurai.com/stories.rss']]),
  ...P('Samayam Tamil', 'https://tamil.samayam.com', 'ta', 'IN', [['top', 'https://tamil.samayam.com/rssfeedsdefault.cms']]),
  ...P('Vikatan', 'https://www.vikatan.com', 'ta', 'IN', [['top', 'https://www.vikatan.com/stories.rss']]),

  // ───────── Telugu ─────────
  ...P('BBC Telugu', 'https://www.bbc.com/telugu', 'te', 'GB', [['top', 'https://feeds.bbci.co.uk/telugu/rss.xml']]),
  ...P('Eenadu', 'https://www.eenadu.net', 'te', 'IN', [['top', 'https://www.eenadu.net/rss/telangana-news.xml']]),
  ...P('Sakshi', 'https://www.sakshi.com', 'te', 'IN', [['top', 'https://www.sakshi.com/rss.xml']]),
  ...P('Andhra Jyothy', 'https://www.andhrajyothy.com', 'te', 'IN', [['top', 'https://www.andhrajyothy.com/rss/latest-news']]),
  ...P('Samayam Telugu', 'https://telugu.samayam.com', 'te', 'IN', [['top', 'https://telugu.samayam.com/rssfeedsdefault.cms']]),
  ...P('NTV Telugu', 'https://ntvtelugu.com', 'te', 'IN', [['top', 'https://ntvtelugu.com/feed']]),
  ...P('TV9 Telugu', 'https://tv9telugu.com', 'te', 'IN', [['top', 'https://tv9telugu.com/feed']]),

  // ───────── Marathi ─────────
  ...P('BBC Marathi', 'https://www.bbc.com/marathi', 'mr', 'GB', [['top', 'https://feeds.bbci.co.uk/marathi/rss.xml']]),
  ...P('Loksatta', 'https://www.loksatta.com', 'mr', 'IN', [['top', 'https://www.loksatta.com/feed/']]),
  ...P('Lokmat', 'https://www.lokmat.com', 'mr', 'IN', [['top', 'https://www.lokmat.com/rss/latest-news/']]),
  ...P('Maharashtra Times', 'https://maharashtratimes.com', 'mr', 'IN', [['top', 'https://maharashtratimes.com/rssfeedsdefault.cms']]),
  ...P('Saam TV', 'https://www.saamtv.com', 'mr', 'IN', [['top', 'https://www.saamtv.com/stories.rss']]),
  ...P('TV9 Marathi', 'https://www.tv9marathi.com', 'mr', 'IN', [['top', 'https://www.tv9marathi.com/feed']]),
  ...P('ABP Majha', 'https://marathi.abplive.com', 'mr', 'IN', [['top', 'https://marathi.abplive.com/home/feed']]),

  // ───────── Gujarati ─────────
  ...P('BBC Gujarati', 'https://www.bbc.com/gujarati', 'gu', 'GB', [['top', 'https://feeds.bbci.co.uk/gujarati/rss.xml']]),
  ...P('Divya Bhaskar', 'https://www.divyabhaskar.co.in', 'gu', 'IN', [['top', 'https://www.divyabhaskar.co.in/rss-v1--category-1035.xml']]),
  ...P('Gujarat Samachar', 'https://www.gujaratsamachar.com', 'gu', 'IN', [['top', 'https://www.gujaratsamachar.com/rss/top-stories']]),
  ...P('Sandesh', 'https://sandesh.com', 'gu', 'IN', [['top', 'https://sandesh.com/rss']]),
  ...P('IAmGujarat', 'https://www.iamgujarat.com', 'gu', 'IN', [['top', 'https://www.iamgujarat.com/rssfeedsdefault.cms']]),
  ...P('TV9 Gujarati', 'https://tv9gujarati.com', 'gu', 'IN', [['top', 'https://tv9gujarati.com/feed']]),
  ...P('ABP Asmita', 'https://gujarati.abplive.com', 'gu', 'IN', [['top', 'https://gujarati.abplive.com/home/feed']]),

  // ───────── Punjabi ─────────
  ...P('BBC Punjabi', 'https://www.bbc.com/punjabi', 'pa', 'GB', [['top', 'https://feeds.bbci.co.uk/punjabi/rss.xml']]),
  ...P('Jagbani', 'https://jagbani.punjabkesari.in', 'pa', 'IN', [['top', 'https://jagbani.punjabkesari.in/rss']]),
  ...P('Ajit', 'https://www.ajitjalandhar.com', 'pa', 'IN', [['top', 'https://www.ajitjalandhar.com/rss']]),
  ...P('Punjabi Tribune', 'https://www.punjabitribuneonline.com', 'pa', 'IN', [['top', 'https://www.punjabitribuneonline.com/feed/']]),
  ...P('ABP Sanjha', 'https://punjabi.abplive.com', 'pa', 'IN', [['top', 'https://punjabi.abplive.com/home/feed']]),
  ...P('Rozana Spokesman', 'https://www.rozanaspokesman.in', 'pa', 'IN', [['top', 'https://www.rozanaspokesman.in/rss_feed/']]),
  ...P('News18 Punjab', 'https://punjab.news18.com', 'pa', 'IN', [['top', 'https://punjab.news18.com/rss/khabar/punjab/punjab.xml']]),

  // ───────── Malayalam ─────────
  ...P('Mathrubhumi', 'https://www.mathrubhumi.com', 'ml', 'IN', [['top', 'https://www.mathrubhumi.com/rss']]),
  ...P('Malayala Manorama', 'https://www.manoramaonline.com', 'ml', 'IN', [['top', 'https://www.manoramaonline.com/news/latest-news.feeds.rss.xml']]),
  ...P('Samayam Malayalam', 'https://malayalam.samayam.com', 'ml', 'IN', [['top', 'https://malayalam.samayam.com/rssfeedsdefault.cms']]),
  ...P('Asianet News', 'https://www.asianetnews.com', 'ml', 'IN', [['top', 'https://www.asianetnews.com/rss']]),
  ...P('Madhyamam', 'https://www.madhyamam.com', 'ml', 'IN', [['top', 'https://www.madhyamam.com/rss']]),
  ...P('Deshabhimani', 'https://www.deshabhimani.com', 'ml', 'IN', [['top', 'https://www.deshabhimani.com/rss']]),
  ...P('Twentyfour News', 'https://www.twentyfournews.com', 'ml', 'IN', [['top', 'https://www.twentyfournews.com/feed']]),

  // ───────── Kannada ─────────
  ...P('Prajavani', 'https://www.prajavani.net', 'kn', 'IN', [['top', 'https://www.prajavani.net/stories.rss']]),
  ...P('Vijay Karnataka', 'https://vijaykarnataka.com', 'kn', 'IN', [['top', 'https://vijaykarnataka.com/rssfeedsdefault.cms']]),
  ...P('Udayavani', 'https://www.udayavani.com', 'kn', 'IN', [['top', 'https://www.udayavani.com/feed']]),
  ...P('TV9 Kannada', 'https://tv9kannada.com', 'kn', 'IN', [['top', 'https://tv9kannada.com/feed']]),
  ...P('Kannada Prabha', 'https://www.kannadaprabha.com', 'kn', 'IN', [['top', 'https://www.kannadaprabha.com/stories.rss']]),
  ...P('Vishwavani', 'https://vishwavani.news', 'kn', 'IN', [['top', 'https://vishwavani.news/feed']]),

  // ───────── Urdu ─────────
  ...P('BBC Urdu', 'https://www.bbc.com/urdu', 'ur', 'GB', [['top', 'https://feeds.bbci.co.uk/urdu/rss.xml']]),
  ...P('DW Urdu', 'https://www.dw.com/ur', 'ur', 'DE', [['world', 'https://rss.dw.com/rdf/rss-ur-all']]),
  ...P('Express News', 'https://www.express.pk', 'ur', 'PK', [['top', 'https://www.express.pk/feed/']]),
  ...P('Inquilab', 'https://www.inquilab.com', 'ur', 'IN', [['top', 'https://www.inquilab.com/rss']]),
  ...P('Dawn News Urdu', 'https://www.dawnnews.tv', 'ur', 'PK', [['top', 'https://www.dawnnews.tv/feeds/home']]),
  ...P('Independent Urdu', 'https://www.independenturdu.com', 'ur', 'GB', [['top', 'https://www.independenturdu.com/rss']]),

  // ───────── Spanish ─────────
  ...P('BBC Mundo', 'https://www.bbc.com/mundo', 'es', 'GB', [['world', 'https://feeds.bbci.co.uk/mundo/rss.xml']]),
  ...P('El País', 'https://elpais.com', 'es', 'ES', [['top', 'https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/portada']]),
  ...P('DW Español', 'https://www.dw.com/es', 'es', 'DE', [['world', 'https://rss.dw.com/rdf/rss-sp-all']]),
  ...P('France 24 Español', 'https://www.france24.com/es/', 'es', 'FR', [['world', 'https://www.france24.com/es/rss']]),
  ...P('El Mundo', 'https://www.elmundo.es', 'es', 'ES', [['top', 'https://e00-elmundo.uecdn.es/elmundo/rss/portada.xml']]),
  ...P('Infobae', 'https://www.infobae.com', 'es', 'AR', [['top', 'https://www.infobae.com/arc/outboundfeeds/rss/']]),
  ...P('El Universal', 'https://www.eluniversal.com.mx', 'es', 'MX', [['top', 'https://www.eluniversal.com.mx/rss.xml']]),
  ...P('La Nación', 'https://www.lanacion.com.ar', 'es', 'AR', [['top', 'https://www.lanacion.com.ar/arc/outboundfeeds/rss/?outputType=xml']]),
  ...P('RTVE', 'https://www.rtve.es', 'es', 'ES', [['top', 'https://api2.rtve.es/rss/temas_noticias.xml']]),

  // ───────── French ─────────
  ...P('Le Monde', 'https://www.lemonde.fr', 'fr', 'FR', [
    ['top', 'https://www.lemonde.fr/rss/une.xml'],
    ['world', 'https://www.lemonde.fr/international/rss_full.xml'],
  ]),
  ...P('France 24 Français', 'https://www.france24.com/fr/', 'fr', 'FR', [['world', 'https://www.france24.com/fr/rss']]),
  ...P('RFI', 'https://www.rfi.fr/fr/', 'fr', 'FR', [['world', 'https://www.rfi.fr/fr/rss']]),
  ...P('DW Français', 'https://www.dw.com/fr', 'fr', 'DE', [['world', 'https://rss.dw.com/rdf/rss-fr-all']]),
  ...P('BBC Afrique', 'https://www.bbc.com/afrique', 'fr', 'GB', [['africa', 'https://feeds.bbci.co.uk/afrique/rss.xml']]),
  ...P('Le Figaro', 'https://www.lefigaro.fr', 'fr', 'FR', [['top', 'https://www.lefigaro.fr/rss/figaro_actualites.xml']]),
  ...P('Franceinfo', 'https://www.francetvinfo.fr', 'fr', 'FR', [['top', 'https://www.francetvinfo.fr/titres.rss']]),

  // ───────── German ─────────
  ...P('Tagesschau', 'https://www.tagesschau.de', 'de', 'DE', [['top', 'https://www.tagesschau.de/xml/rss2']]),
  ...P('DW Deutsch', 'https://www.dw.com/de', 'de', 'DE', [['world', 'https://rss.dw.com/rdf/rss-de-all']]),
  ...P('Der Spiegel', 'https://www.spiegel.de', 'de', 'DE', [['top', 'https://www.spiegel.de/schlagzeilen/index.rss']]),
  ...P('Die Zeit', 'https://www.zeit.de', 'de', 'DE', [['top', 'https://newsfeed.zeit.de/index']]),
  ...P('Süddeutsche Zeitung', 'https://www.sueddeutsche.de', 'de', 'DE', [['top', 'https://rss.sueddeutsche.de/rss/Topthemen']]),
  ...P('heise online', 'https://www.heise.de', 'de', 'DE', [['technology', 'https://www.heise.de/rss/heise-atom.xml']]),
  ...P('FAZ', 'https://www.faz.net', 'de', 'DE', [['top', 'https://www.faz.net/rss/aktuell/']]),

  // ───────── Portuguese ─────────
  ...P('BBC News Brasil', 'https://www.bbc.com/portuguese', 'pt', 'GB', [['world', 'https://feeds.bbci.co.uk/portuguese/rss.xml']]),
  ...P('g1', 'https://g1.globo.com', 'pt', 'BR', [['top', 'https://g1.globo.com/rss/g1/']]),
  ...P('Folha de S.Paulo', 'https://www.folha.uol.com.br', 'pt', 'BR', [['top', 'https://feeds.folha.uol.com.br/emcimadahora/rss091.xml']]),
  ...P('DW Brasil', 'https://www.dw.com/pt-br', 'pt', 'DE', [['world', 'https://rss.dw.com/rdf/rss-br-all']]),
  ...P('CNN Brasil', 'https://www.cnnbrasil.com.br', 'pt', 'BR', [['top', 'https://www.cnnbrasil.com.br/feed/']]),
  ...P('Público', 'https://www.publico.pt', 'pt', 'PT', [['top', 'https://feeds.feedburner.com/PublicoRSS']]),
  ...P('RTP Notícias', 'https://www.rtp.pt/noticias/', 'pt', 'PT', [['top', 'https://www.rtp.pt/noticias/rss']]),

  // ───────── Arabic ─────────
  ...P('BBC Arabic', 'https://www.bbc.com/arabic', 'ar', 'GB', [['world', 'https://feeds.bbci.co.uk/arabic/rss.xml']]),
  ...P('Al Jazeera Arabic', 'https://www.aljazeera.net', 'ar', 'QA', [['world', 'https://www.aljazeera.net/aljazeerarss/a7c186be-1baa-4bd4-9d80-a84db769f779/73d0e1b4-532f-45ef-b135-bfdff8b8cab9']]),
  ...P('DW Arabic', 'https://www.dw.com/ar', 'ar', 'DE', [['world', 'https://rss.dw.com/rdf/rss-ar-all']]),
  ...P('France 24 Arabic', 'https://www.france24.com/ar/', 'ar', 'FR', [['world', 'https://www.france24.com/ar/rss']]),
  ...P('Sky News Arabia', 'https://www.skynewsarabia.com', 'ar', 'AE', [['world', 'https://www.skynewsarabia.com/rss']]),
  ...P('Asharq Al-Awsat', 'https://aawsat.com', 'ar', 'SA', [['world', 'https://aawsat.com/feed']]),
];
