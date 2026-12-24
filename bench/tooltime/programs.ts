// Programs of the kinds agents write on real sites (blind wait(n), scroll loops, js() to look something up), for run.ts.
// `calls` are run one after the other in one session, with a pause between them for the model's turn (not counted).
// `must` is what the page or an answer has to contain for the run to count as having read the page.

export interface Program {
  id: string;
  calls: string[];
  must: RegExp;
}

const BOTTOM = "js('window.scrollTo(0, document.body.scrollHeight)')";

export const PROGRAMS: Program[] = [
  { id: 'maps-search', calls: ["open('https://www.google.com/maps/search/bus+stop/@37.11,-79.28,13z'); wait(3); js('location.href')", "find('bus stop')"], must: /bus stop/i },
  { id: 'maps-again', calls: ["open('https://www.google.com/maps/search/libraries+in+ottawa'); wait(3); js('location.href')", "open('https://www.google.com/maps/search/libraries+in+ottawa'); wait(3); find('library')"], must: /library/i },
  { id: 'maps-click', calls: ["open('https://www.google.com/maps/search/museums+in+boston'); wait(3); click('Museum of Science'); wait(2); js('location.href')"], must: /Museum of Science[\s\S]*(Directions|Closed|Open|reviews)/i },
  { id: 'coursera-scroll', calls: [`open('https://www.coursera.org/search?query=machine%20learning'); wait(3); ${BOTTOM}; wait(2); js('document.querySelectorAll("a").length'); find('Course')`], must: /Course[\s\S]*(Beginner|Intermediate)/i },
  { id: 'wolfram-fill', calls: ["open('https://www.wolframalpha.com/'); fill('Enter what you want to calculate or know about', 'derivative of x^2'); press('Enter'); wait(5); find('derivative')"], must: /derivative/i },
  { id: 'hf-records', calls: ["open('https://huggingface.co/models?sort=created&author=google'); wait(2); records('google', pages=1)"], must: /google\/[\w.-]+/i },
  { id: 'hf-typed', calls: ["open('https://huggingface.co/models'); fill('Filter by name', 'whisper'); wait(2); find('whisper')"], must: /whisper/i },
  { id: 'github-search', calls: ["open('https://github.com/search?q=headless+browser&type=repositories'); wait(3); find('browser')"], must: /headless[\s\S]*browser/i },
  { id: 'espn-scores', calls: ["open('https://www.espn.com/nba/standings'); wait(3); find('Boston')"], must: /Boston|BOS/ },
  { id: 'bbc-news', calls: ["open('https://www.bbc.com/news'); wait(2); find('news')", "click('Business'); wait(2); find('business')"], must: /business/i },
  { id: 'cambridge', calls: ["open('https://dictionary.cambridge.org/dictionary/english/sustainability'); wait(2); find('noun')"], must: /sustainability[\s\S]*noun/i },
  { id: 'apple-shop', calls: ["open('https://www.apple.com/shop/buy-mac/macbook-air'); wait(3); find('$')"], must: /MacBook Air[\s\S]*\$\d/i },
  { id: 'arxiv-search', calls: ["open('https://arxiv.org/search/?query=web+agents&searchtype=all'); wait(2); find('Submitted')"], must: /Submitted/ },
  { id: 'bing-search', calls: ["engine('chrome'); open('https://www.bing.com/search?q=largest+lakes+in+canada'); wait(2); find('lake')"], must: /lake/i },
  { id: 'amazon-search', calls: [`open('https://www.amazon.com/s?k=usb+c+hub'); wait(3); ${BOTTOM}; wait(2); find('USB')`], must: /USB/i },
  { id: 'booking-search', calls: ["open('https://www.booking.com/searchresults.html?ss=Toronto'); wait(3); find('Toronto')"], must: /Toronto/ },
  { id: 'algolia-waittext', calls: ["open('https://hn.algolia.com/?q=browser+agents'); wait('points'); find('points')"], must: /points/ },
  { id: 'crates-spa', calls: ["open('https://crates.io/search?q=browser'); wait(2); js('document.title'); find('Downloads')"], must: /browser[\s\S]*Downloads/i },
  { id: 'steam-scroll', calls: [`engine('chrome'); open('https://store.steampowered.com/search/?term=puzzle'); ${BOTTOM}; wait(2); ${BOTTOM}; wait(2); find('Puzzle')`], must: /Puzzle/i },
  { id: 'youtube-search', calls: ["open('https://www.youtube.com/results?search_query=knitting+basics'); wait(3); find('views')"], must: /views/ },
  { id: 'flights-home', calls: ["open('https://www.google.com/travel/flights'); wait(3); find('Where')"], must: /Where (?:from|to)/i },

  // round two: a search from the front page, a wait for a guessed word, a click that opens another page
  { id: 'search-coursera', calls: ["open('https://www.coursera.org/'); search('renewable energy'); find('energy')"], must: /energy[\s\S]*(Beginner|Intermediate)/i },
  { id: 'search-imdb', calls: ["open('https://www.imdb.com/'); search('metropolis')"], must: /Metropolis[\s\S]*1927/ },
  { id: 'search-maps', calls: ["open('https://www.google.com/maps/'); search('museums in boston'); find('museum')"], must: /Museum of Science|Museum of Fine Arts/ },
  { id: 'search-mdn', calls: ["open('https://developer.mozilla.org/en-US/'); search('flexbox')"], must: /flexbox/i },
  { id: 'search-openlibrary', calls: ["open('https://openlibrary.org/'); search('whale')"], must: /whale/i },
  { id: 'search-soundcloud', calls: ["open('https://soundcloud.com/'); search('jazz')"], must: /jazz/i },
  { id: 'search-ikea', calls: ["open('https://www.ikea.com/ca/en/'); search('desk'); find('$')"], must: /desk[\s\S]*\$\d/i },
  { id: 'search-goodreads', calls: ["open('https://www.goodreads.com/'); search('dune')"], must: /Dune[\s\S]*Frank Herbert/ },
  { id: 'search-youtube', calls: ["open('https://www.youtube.com/'); search('knitting')"], must: /views/ },
  { id: 'search-arxiv', calls: ["open('https://arxiv.org/'); search('web agents'); find('Submitted')"], must: /Submitted/ },
  { id: 'miss-coursera', calls: ["open('https://www.coursera.org/search?query=python'); click('Python for Everybody'); wait('Lecturer'); read()"], must: /Python for Everybody/ },
  { id: 'miss-maps', calls: ["open('https://www.google.com/maps/search/museums+in+boston'); click('Museum of Science'); wait('Lowest'); find('Museum')"], must: /Museum of Science/ },
  { id: 'miss-espn', calls: ["open('https://www.espn.com/nba/standings'); wait('Results'); find('Boston')"], must: /Boston|BOS/ },
  { id: 'miss-guardian', calls: ["open('https://www.theguardian.com/international'); wait('Top stories', or='Results'); find('news')"], must: /news/i },
  { id: 'miss-finance', calls: ["open('https://finance.yahoo.com/quote/MSFT/'); wait('Results'); find('Microsoft')"], must: /Microsoft/ },
  { id: 'miss-pydocs', calls: ["open('https://docs.python.org/3/library/json.html'); wait('Results'); find('dumps')"], must: /dumps/ },
  { id: 'hit-wolfram', calls: ["open('https://www.wolframalpha.com/'); fill('Enter what you want to calculate or know about', 'population of Portugal'); press('Enter'); wait('Result', or='people'); find('people')"], must: /people/ },
  { id: 'click-imdb', calls: ["open('https://www.imdb.com/title/tt0017136/'); click('User reviews'); wait('reviews'); read()"], must: /review/i },
  { id: 'click-github', calls: ["open('https://github.com/microsoft/vscode'); click('Issues'); wait('Open'); find('issue')"], must: /issue/i },
  { id: 'click-espn', calls: ["open('https://www.espn.com/nba/standings'); click('Boston Celtics'); wait('Schedule'); read()"], must: /Celtics/ },
];
