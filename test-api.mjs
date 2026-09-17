// Smoke test for the configured Instagram provider.
//   RAPIDAPI_KEY=xxx node test-api.mjs udaancreatives
// The key is read from the environment — never hardcode it in a file that
// sits in the repo (this one previously shipped a live key to the browser).

const username = process.argv[2] || 'udaancreatives';
const key = process.env.RAPIDAPI_KEY;
const host = process.env.RAPIDAPI_IG_HOST || 'instagram-scraper-api2.p.rapidapi.com';

if (!key) {
    console.error('Set RAPIDAPI_KEY in your environment first.');
    process.exit(1);
}

const res = await fetch(`https://${host}/v1/info?username_or_id_or_url=${encodeURIComponent(username)}`, {
    headers: { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': host }
});

console.log('STATUS:', res.status);
console.log('RESPONSE:', (await res.text()).slice(0, 2000));
