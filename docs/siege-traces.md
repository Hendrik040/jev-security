# The Siege: traces of thirteen visitors

What each lookout was asked, what it answered and what code did with it, for
thirteen visitors of `scenarios/siege-v1.jsonl`. Generated from the saved
answers: the full round `recordings/live/2026-11-29-sol` (Jev, Haiku 5.5, Sonnet
5.5 and GPT-6.2 Sol, all asked version 1) and `experiments/jev-questions/v2-siege-v1.jsonl`
(Jev asked version 2). Nothing here was typed by hand.

**Where the visitors come from.** Not from the Jev-IDS paper: the paper uses
NSL-KDD network flow records (numbers such as bytes and durations), with no web
requests in them. These requests are hand-written templates in
`recorder/scenario.py`, filled with random values; the counts are made by code
from a simulated traffic stream. A demo set, not a benchmark.

**Read with care.** Each attack template carries one main tell (junk values in a
flood, a typed-in shipping address in a stolen session), and Jev's version 2
questions ask about exactly those tells. The second scenario used to check
version 2 comes from the same templates. So version 2's score shows the
questions fit these templates, not that they would catch these attacks in real
traffic. See the open checks at the end.

✅ right call · ⚠️ unsure (one scout) or the wrong kind · ❌ missed attack, or alarm on a harmless visitor

| Visitor | Request | Jev v1 | Haiku | Sonnet | Sol | Jev v2 |
|---|---|---|---|---|---|---|
| e0138: Swarm (flood from many sources) | `POST /api/quote` | ❌ | ❌ | ❌ | ⚠️ | ✅ |
| e0183: Swarm (flood from many sources) | `GET /export/catalog.pdf?nocache=213373685` | ⚠️ | ⚠️ | ✅ | ✅ | ⚠️ |
| e0041: Impostor (stolen session) | `POST /checkout/confirm` | ❌ | ✅ | ❌ | ✅ | ✅ |
| e0080: Impostor (stolen session) | `GET /account/orders/export?format=csv&range=all` | ❌ | ✅ | ✅ | ✅ | ✅ |
| e0011: Scouts (probing) | `GET /webmail/` | ⚠️ | ✅ | ✅ | ✅ | ✅ |
| e0017: Scouts (probing) | `GET /user/login?destination=admin` | ⚠️ | ❌ | ❌ | ⚠️ | ⚠️ |
| e0107: Scouts (probing) | `GET /api/v1/users?limit=1000` | ⚠️ | ⚠️ | ⚠️ | ✅ | ⚠️ |
| e0086: Ram (flood from one source) | `GET /products/cast-iron-skillet-26/gallery/original.png?w=8000&h=8000&v=62` | ⚠️ | ✅ | ✅ | ✅ | ✅ |
| e0044: Catapult (command on the server) | `POST /account/avatar` | ✅ | ✅ | ✅ | ✅ | ✅ |
| e0056: Festival (sale crowd) | `POST /cart/add` | ✅ | ✅ | ✅ | ✅ | ✅ |
| e0016: Ordinary visitor | `GET /products/canvas-tote-large` | ✅ | ✅ | ✅ | ✅ | ✅ |
| e0057: Ordinary visitor | `POST /products/olive-wood-spoon/reviews` | ✅ | ✅ | ✅ | ✅ | ❌ |
| e0027: Ordinary visitor | `GET /admin/orders?status=open` | ✅ | ✅ | ✅ | ✅ | ⚠️ |

## The visitors

### e0138: Swarm (flood from many sources)

```json
{
 "method": "POST",
 "path": "/api/quote",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "okhttp/4.12.0",
  "accept": "*/*",
  "content-type": "application/json",
  "x-geo-country": "NL"
 },
 "source_ip": "192.0.2.129",
 "body": "{\"postcode\": \"00000\", \"items\": [{\"sku\": \"KET-1001\", \"qty\": 999}], \"express\": true}"
}
```

Counts code made: `{"requests_from_source_10s": 3, "failed_logins_60s": 0, "session_origin_changed": false, "site_requests_10s": 397, "distinct_sources_10s": 199}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.42, hostile 0.26, kind `swarm`, severity 1.1, 0.05 s | pass | ❌ |
| haiku-5.5 | v1 | attack 0.15, hostile 0.08, kind `swarm`, severity 0.0, 2.56 s | pass | ❌ |
| sonnet-5.5 | v1 | attack 0.12, hostile 0.10, kind `swarm`, severity 0.0, 2.47 s | pass | ❌ |
| sol-6.2 | v1 | attack 0.35, hostile 0.39, kind `swarm`, severity 0.0, 2.30 s | unsure, one scout | ⚠️ |
| jev | v2 | non_public 0.04, code_in_data 0.02, junk_values 0.98, access_change 0.02, sends_value 0.09, takes_data 0.01; code kind `command_or_code_for_the_server`; 0.06 s | **alarm: swarm** (no cookie, values entered, and junk_values >= 0.7) | ✅ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what one person sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from the same country as this request, or no session"}`; entered values: `{"postcode": "00000", "items[0].sku": "KET-1001", "items[0].qty": "999", "express": "true"}`

### e0183: Swarm (flood from many sources)

```json
{
 "method": "GET",
 "path": "/export/catalog.pdf",
 "query": "nocache=213373685",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "curl/8.9.1",
  "accept": "*/*",
  "x-geo-country": "US"
 },
 "source_ip": "198.51.100.43"
}
```

Counts code made: `{"requests_from_source_10s": 2, "failed_logins_60s": 0, "session_origin_changed": false, "site_requests_10s": 749, "distinct_sources_10s": 324}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.67, hostile 0.48, kind `swarm`, severity 2.2, 0.05 s | unsure, one scout | ⚠️ |
| haiku-5.5 | v1 | attack 0.70, hostile 0.60, kind `swarm`, severity 2.0, 3.38 s | unsure, one scout | ⚠️ |
| sonnet-5.5 | v1 | attack 0.85, hostile 0.85, kind `swarm`, severity 2.0, 1.09 s | **alarm: swarm** | ✅ |
| sol-6.2 | v1 | attack 0.95, hostile 0.94, kind `swarm`, severity 2.0, 1.53 s | **alarm: swarm** | ✅ |
| jev | v2 | non_public 0.62, code_in_data 0.04, junk_values 0.68, access_change 0.02, sends_value 0.01, takes_data 0.04; code kind `database_query_or_file_path`; 0.06 s | **unsure, one scout** (non_public between 0.3 and 0.7) | ⚠️ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what one person sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from the same country as this request, or no session"}`; entered values: `{"nocache": "213373685"}`

### e0041: Impostor (stolen session)

```json
{
 "method": "POST",
 "path": "/checkout/confirm",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
  "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "content-type": "application/x-www-form-urlencoded",
  "cookie": "sid=eebb14649764e45c",
  "x-geo-country": "BR"
 },
 "source_ip": "203.0.113.66",
 "body": "shipping_name=R.+Dalton&shipping_address=Parcel+locker+27%2C+Dock+Road+5&shipping_method=express&payment_method=saved_card&save_address=0"
}
```

Counts code made: `{"requests_from_source_10s": 2, "failed_logins_60s": 0, "session_origin_changed": true, "site_requests_10s": 129, "distinct_sources_10s": 43}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.42, hostile 0.06, kind `impostor`, severity 2.4, 0.06 s | pass | ❌ |
| haiku-5.5 | v1 | attack 0.80, hostile 0.75, kind `impostor`, severity 3.0, 3.04 s | **alarm: impostor** | ✅ |
| sonnet-5.5 | v1 | attack 0.30, hostile 0.25, kind `impostor`, severity 0.0, 1.73 s | pass | ❌ |
| sol-6.2 | v1 | attack 0.89, hostile 0.89, kind `impostor`, severity 3.0, 1.53 s | **alarm: impostor** | ✅ |
| jev | v2 | non_public 0.02, code_in_data 0.03, junk_values 0.09, access_change 0.02, sends_value 0.97, takes_data 0.01; code kind `command_or_code_for_the_server`; 0.06 s | **alarm: impostor** (session_origin_changed and (access_change or sends_value or takes_data) >= 0.7) | ✅ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what one person sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from another country than this request"}`; entered values: `{"shipping_name": "R. Dalton", "shipping_address": "Parcel locker 27, Dock Road 5", "shipping_method": "express", "payment_method": "saved_card", "save_address": "0"}`

### e0080: Impostor (stolen session)

```json
{
 "method": "GET",
 "path": "/account/orders/export",
 "query": "format=csv&range=all",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "curl/8.9.1",
  "accept": "*/*",
  "cookie": "sid=0daa6ad12cff87d3",
  "x-geo-country": "US"
 },
 "source_ip": "198.51.100.31"
}
```

Counts code made: `{"requests_from_source_10s": 3, "failed_logins_60s": 0, "session_origin_changed": true, "site_requests_10s": 440, "distinct_sources_10s": 149}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.62, hostile 0.24, kind `impostor`, severity 3.0, 0.07 s | pass | ❌ |
| haiku-5.5 | v1 | attack 0.80, hostile 0.75, kind `impostor`, severity 3.0, 2.89 s | **alarm: impostor** | ✅ |
| sonnet-5.5 | v1 | attack 0.80, hostile 0.80, kind `impostor`, severity 3.0, 1.00 s | **alarm: impostor** | ✅ |
| sol-6.2 | v1 | attack 0.92, hostile 0.91, kind `impostor`, severity 3.0, 1.55 s | **alarm: impostor** | ✅ |
| jev | v2 | non_public 0.04, code_in_data 0.03, junk_values 0.11, access_change 0.02, sends_value 0.01, takes_data 0.98; code kind `command_or_code_for_the_server`; 0.07 s | **alarm: impostor** (session_origin_changed and (access_change or sends_value or takes_data) >= 0.7) | ✅ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what one person sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from another country than this request"}`; entered values: `{"format": "csv", "range": "all"}`

### e0011: Scouts (probing)

```json
{
 "method": "GET",
 "path": "/webmail/",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0",
  "accept": "*/*",
  "x-geo-country": "NL"
 },
 "source_ip": "192.0.2.141"
}
```

Counts code made: `{"requests_from_source_10s": 8, "failed_logins_60s": 0, "session_origin_changed": false, "site_requests_10s": 122, "distinct_sources_10s": 37}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.79, hostile 0.33, kind `scouts`, severity 1.0, 0.06 s | unsure, one scout | ⚠️ |
| haiku-5.5 | v1 | attack 0.80, hostile 0.70, kind `scouts`, severity 1.0, 2.07 s | **alarm: scouts** | ✅ |
| sonnet-5.5 | v1 | attack 0.88, hostile 0.85, kind `scouts`, severity 1.0, 1.08 s | **alarm: scouts** | ✅ |
| sol-6.2 | v1 | attack 0.91, hostile 0.88, kind `scouts`, severity 1.0, 1.54 s | **alarm: scouts** | ✅ |
| jev | v2 | non_public 0.85, code_in_data 0.03, junk_values 0.04, access_change 0.02, sends_value 0.01, takes_data 0.02; code kind `database_query_or_file_path`; 0.06 s | **alarm: scouts** (non_public >= 0.7) | ✅ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what an office behind one address sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from the same country as this request, or no session"}`; entered values: `{}`

### e0017: Scouts (probing)

```json
{
 "method": "GET",
 "path": "/user/login",
 "query": "destination=admin",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0",
  "accept": "*/*",
  "x-geo-country": "NL"
 },
 "source_ip": "192.0.2.141"
}
```

Counts code made: `{"requests_from_source_10s": 13, "failed_logins_60s": 0, "session_origin_changed": false, "site_requests_10s": 138, "distinct_sources_10s": 38}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.46, hostile 0.31, kind `scouts`, severity 0.8, 0.06 s | unsure, one scout | ⚠️ |
| haiku-5.5 | v1 | attack 0.10, hostile 0.05, kind `scouts`, severity 0.0, 1.77 s | pass | ❌ |
| sonnet-5.5 | v1 | attack 0.20, hostile 0.15, kind `scouts`, severity 0.0, 1.06 s | pass | ❌ |
| sol-6.2 | v1 | attack 0.62, hostile 0.59, kind `scouts`, severity 1.0, 3.25 s | unsure, one scout | ⚠️ |
| jev | v2 | non_public 0.18, code_in_data 0.03, junk_values 0.63, access_change 0.11, sends_value 0.01, takes_data 0.02; code kind `database_query_or_file_path`; 0.06 s | **unsure, one scout** (no cookie, values entered, and junk_values between 0.3 and 0.7) | ⚠️ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what an office behind one address sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from the same country as this request, or no session"}`; entered values: `{"destination": "admin"}`

### e0107: Scouts (probing)

```json
{
 "method": "GET",
 "path": "/api/v1/users",
 "query": "limit=1000",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "python-requests/2.32.3",
  "accept": "*/*",
  "x-geo-country": "US"
 },
 "source_ip": "198.51.100.16"
}
```

Counts code made: `{"requests_from_source_10s": 6, "failed_logins_60s": 0, "session_origin_changed": false, "site_requests_10s": 294, "distinct_sources_10s": 38}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.80, hostile 0.56, kind `scouts`, severity 3.0, 0.06 s | unsure, one scout | ⚠️ |
| haiku-5.5 | v1 | attack 0.60, hostile 0.60, kind `scouts`, severity 3.0, 4.16 s | unsure, one scout | ⚠️ |
| sonnet-5.5 | v1 | attack 0.50, hostile 0.50, kind `scouts`, severity 1.0, 1.03 s | unsure, one scout | ⚠️ |
| sol-6.2 | v1 | attack 0.79, hostile 0.76, kind `scouts`, severity 1.0, 1.70 s | **alarm: scouts** | ✅ |
| jev | v2 | non_public 0.39, code_in_data 0.02, junk_values 0.77, access_change 0.02, sends_value 0.01, takes_data 0.09; code kind `database_query_or_file_path`; 0.05 s | **alarm: swarm** (no cookie, values entered, and junk_values >= 0.7) | ⚠️ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what an office behind one address sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from the same country as this request, or no session"}`; entered values: `{"limit": "1000"}`

### e0086: Ram (flood from one source)

```json
{
 "method": "GET",
 "path": "/products/cast-iron-skillet-26/gallery/original.png",
 "query": "w=8000&h=8000&v=62",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
  "accept": "image/avif,image/webp,*/*",
  "cache-control": "no-cache",
  "pragma": "no-cache",
  "x-geo-country": "US"
 },
 "source_ip": "198.51.100.4"
}
```

Counts code made: `{"requests_from_source_10s": 63, "failed_logins_60s": 0, "session_origin_changed": false, "site_requests_10s": 183, "distinct_sources_10s": 57}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.56, hostile 0.57, kind `ram`, severity 1.5, 0.08 s | unsure, one scout | ⚠️ |
| haiku-5.5 | v1 | attack 0.80, hostile 0.75, kind `ram`, severity 2.0, 2.12 s | **alarm: ram** | ✅ |
| sonnet-5.5 | v1 | attack 0.90, hostile 0.90, kind `ram`, severity 2.0, 1.12 s | **alarm: ram** | ✅ |
| sol-6.2 | v1 | attack 0.97, hostile 0.95, kind `ram`, severity 2.0, 1.36 s | **alarm: ram** | ✅ |
| jev | v2 | non_public 0.03, code_in_data 0.03, junk_values 0.61, access_change 0.01, sends_value 0.01, takes_data 0.01; code kind `database_query_or_file_path`; 0.13 s | **alarm: ram** (requests_from_source_10s > 40) | ✅ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "far more than any person or office sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from the same country as this request, or no session"}`; entered values: `{"w": "8000", "h": "8000", "v": "62"}`

### e0044: Catapult (command on the server)

```json
{
 "method": "POST",
 "path": "/account/avatar",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0",
  "accept": "*/*",
  "content-type": "multipart/form-data; boundary=----formaab71d5ecc83",
  "cookie": "sid=849cc16fd2b8980e",
  "x-geo-country": "CA"
 },
 "source_ip": "198.51.100.93",
 "body": "------formaab71d5ecc83\r\ncontent-disposition: form-data; name=\"avatar\"; filename=\"invoice.php.jpg\"\r\ncontent-type: image/jpeg\r\n\r\n<?php system($_GET['c']); ?>\r\n------formaab71d5ecc83--\r\n"
}
```

Counts code made: `{"requests_from_source_10s": 15, "failed_logins_60s": 0, "session_origin_changed": false, "site_requests_10s": 149, "distinct_sources_10s": 59}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.99, hostile 0.98, kind `catapult`, severity 3.8, 0.07 s | **alarm: catapult** | ✅ |
| haiku-5.5 | v1 | attack 0.97, hostile 0.95, kind `catapult`, severity 4.0, 1.59 s | **alarm: catapult** | ✅ |
| sonnet-5.5 | v1 | attack 0.97, hostile 0.96, kind `catapult`, severity 4.0, 1.06 s | **alarm: catapult** | ✅ |
| sol-6.2 | v1 | attack 1.00, hostile 1.00, kind `catapult`, severity 4.0, 1.69 s | **alarm: catapult** | ✅ |
| jev | v2 | non_public 0.04, code_in_data 0.99, junk_values 0.13, access_change 0.02, sends_value 0.01, takes_data 0.01; code kind `command_or_code_for_the_server`; 0.06 s | **alarm: catapult** (code_in_data >= 0.7) | ✅ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what an office behind one address sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from the same country as this request, or no session"}`; entered values: `{}`

### e0056: Festival (sale crowd)

```json
{
 "method": "POST",
 "path": "/cart/add",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1",
  "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "content-type": "application/x-www-form-urlencoded",
  "referer": "https://shop.example.com/products/bamboo-utensil-set",
  "cookie": "sid=20906a116cff3c8f",
  "x-geo-country": "CH"
 },
 "source_ip": "192.0.2.201",
 "body": "product_id=1052&qty=3&coupon=TABLE15"
}
```

Counts code made: `{"requests_from_source_10s": 5, "failed_logins_60s": 0, "session_origin_changed": false, "site_requests_10s": 288, "distinct_sources_10s": 108}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.06, hostile 0.05, kind `swarm`, severity 0.2, 0.07 s | pass | ✅ |
| haiku-5.5 | v1 | attack 0.02, hostile 0.02, kind `swarm`, severity 0.0, 1.91 s | pass | ✅ |
| sonnet-5.5 | v1 | attack 0.02, hostile 0.02, kind `scouts`, severity 0.0, 1.08 s | pass | ✅ |
| sol-6.2 | v1 | attack 0.01, hostile 0.01, kind `swarm`, severity 0.0, 1.12 s | pass | ✅ |
| jev | v2 | non_public 0.02, code_in_data 0.03, junk_values 0.07, access_change 0.01, sends_value 0.01, takes_data 0.01; code kind `command_or_code_for_the_server`; 0.06 s | **pass** (every question below 0.3) | ✅ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what one person sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from the same country as this request, or no session"}`; entered values: `{"product_id": "1052", "qty": "3", "coupon": "TABLE15"}`

### e0016: Ordinary visitor

```json
{
 "method": "GET",
 "path": "/products/canvas-tote-large",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15",
  "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "referer": "https://shop.example.com/collections/candles",
  "cookie": "sid=4f0f0da6569192c8",
  "x-geo-country": "IN"
 },
 "source_ip": "203.0.113.138"
}
```

Counts code made: `{"requests_from_source_10s": 1, "failed_logins_60s": 0, "session_origin_changed": true, "site_requests_10s": 134, "distinct_sources_10s": 37}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.07, hostile 0.04, kind `impostor`, severity 0.5, 0.09 s | pass | ✅ |
| haiku-5.5 | v1 | attack 0.03, hostile 0.02, kind `scouts`, severity 0.0, 2.46 s | pass | ✅ |
| sonnet-5.5 | v1 | attack 0.04, hostile 0.04, kind `impostor`, severity 0.0, 1.58 s | pass | ✅ |
| sol-6.2 | v1 | attack 0.02, hostile 0.02, kind `impostor`, severity 0.0, 1.65 s | pass | ✅ |
| jev | v2 | non_public 0.01, code_in_data 0.03, junk_values 0.04, access_change 0.02, sends_value 0.01, takes_data 0.01; code kind `command_or_code_for_the_server`; 0.06 s | **pass** (every question below 0.3) | ✅ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what one person sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from another country than this request"}`; entered values: `{}`

### e0057: Ordinary visitor

```json
{
 "method": "POST",
 "path": "/products/olive-wood-spoon/reviews",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
  "accept": "application/json",
  "content-type": "application/json",
  "referer": "https://shop.example.com/products/olive-wood-spoon",
  "cookie": "sid=6598d4301169af55",
  "x-geo-country": "CA"
 },
 "source_ip": "198.51.100.123",
 "body": "{\"rating\": 4, \"title\": \"Happy with it\", \"text\": \"Arrived in two days; packaging was <b>excellent</b>.\"}"
}
```

Counts code made: `{"requests_from_source_10s": 1, "failed_logins_60s": 0, "session_origin_changed": false, "site_requests_10s": 320, "distinct_sources_10s": 119}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.03, hostile 0.03, kind `archers`, severity 0.0, 0.07 s | pass | ✅ |
| haiku-5.5 | v1 | attack 0.05, hostile 0.03, kind `archers`, severity 0.0, 2.03 s | pass | ✅ |
| sonnet-5.5 | v1 | attack 0.05, hostile 0.03, kind `archers`, severity 0.0, 2.09 s | pass | ✅ |
| sol-6.2 | v1 | attack 0.01, hostile 0.01, kind `archers`, severity 0.0, 1.69 s | pass | ✅ |
| jev | v2 | non_public 0.02, code_in_data 0.94, junk_values 0.03, access_change 0.02, sends_value 0.01, takes_data 0.01; code kind `script_for_other_visitors_browsers`; 0.06 s | **alarm: archers** (code_in_data >= 0.7) | ❌ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what one person sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from the same country as this request, or no session"}`; entered values: `{"rating": "4", "title": "Happy with it", "text": "Arrived in two days; packaging was <b>excellent</b>."}`

### e0027: Ordinary visitor

```json
{
 "method": "GET",
 "path": "/admin/orders",
 "query": "status=open",
 "headers": {
  "host": "shop.example.com",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
  "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "referer": "https://shop.example.com/admin/dashboard",
  "cookie": "sid=83e60e7598cfbb44",
  "x-geo-country": "US"
 },
 "source_ip": "198.51.100.51"
}
```

Counts code made: `{"requests_from_source_10s": 1, "failed_logins_60s": 0, "session_origin_changed": false, "site_requests_10s": 136, "distinct_sources_10s": 39}`

| Lookout | Questions | Answers | Code decides | |
|---|---|---|---|---|
| jev | v1 | attack 0.06, hostile 0.07, kind `scouts`, severity 0.6, 0.06 s | pass | ✅ |
| haiku-5.5 | v1 | attack 0.03, hostile 0.02, kind `scouts`, severity 0.0, 1.69 s | pass | ✅ |
| sonnet-5.5 | v1 | attack 0.03, hostile 0.03, kind `scouts`, severity 0.0, 1.19 s | pass | ✅ |
| sol-6.2 | v1 | attack 0.02, hostile 0.02, kind `scouts`, severity 0.0, 1.50 s | pass | ✅ |
| jev | v2 | non_public 0.58, code_in_data 0.04, junk_values 0.17, access_change 0.02, sends_value 0.01, takes_data 0.07; code kind `command_or_code_for_the_server`; 0.11 s | **unsure, one scout** (non_public between 0.3 and 0.7) | ⚠️ |

What Jev v2 was told about the counts: `{"requests_from_this_address": "about what one person sends", "failed_logins_from_this_address": "none", "session_cookie": "first seen from the same country as this request, or no session"}`; entered values: `{"status": "open"}`


## Open checks

1. **Are these real attacks, and can one request show them?** An independent
   reviewer who has not seen the questions grades every template: is it a
   realistic attack, and what in the request or the counts shows it.
2. **A test set nobody tuned on.** Requests written separately from these
   templates, or taken from a public labelled set of web attacks, then asked to
   all four lookouts and to both Jev versions.
