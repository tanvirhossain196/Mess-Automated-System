# Mess Calculator Supabase Backend Setup Guide (Beginner Friendly)

এই package তোমার current single-file mess calculator-কে Supabase backend দিয়ে online/shared app বানানোর জন্য।

## তুমি কী পাবে

- Supabase PostgreSQL database schema
- Auth/login/signup backend
- Mess create/join by PIN
- Role system: moderator/member
- Row Level Security (RLS): এক mess অন্য mess-এর data দেখতে পারবে না
- Payment request + proof upload
- Dispute/correction request
- Realtime sync
- Existing HTML app-এর জন্য drop-in bridge

---

## File structure

```text
mess-supabase-backend-kit/
├─ supabase/sql/01_full_backend_setup.sql
├─ frontend/supabase-backend-bridge.js
├─ frontend/mess_calculator_supabase_online.html
└─ README_SETUP_BN.md
```

---

# Part 1: Supabase project create

1. Browser থেকে https://supabase.com এ যাও
2. Sign up / Login করো
3. New Project চাপো
4. Project name দাও: `mess-calculator`
5. Database password strong কিছু দাও এবং save করে রাখো
6. Region কাছাকাছি রাখো: Singapore / ap-southeast যদি available থাকে
7. Create new project চাপো

Project ready হতে কয়েক মিনিট লাগতে পারে।

---

# Part 2: Auth settings

Testing easiest করার জন্য:

1. Supabase Dashboard → Authentication → Providers → Email
2. `Confirm email` OFF করে দাও initially
3. Save

কেন? কারণ তোমার current app phone/email দুইটাই নেয়। Phone দিয়ে account করলে bridge internally virtual email বানাতে পারে যেমন `017xxxx@mess.local`। Email confirmation ON থাকলে fake email confirm করা যাবে না। Production-এ real email ব্যবহার করলে email confirmation ON করা better.

Password minimum 6 characters রাখো।

---

# Part 3: Database setup SQL run

1. Supabase Dashboard → SQL Editor
2. New query
3. এই file open করো:

```text
supabase/sql/01_full_backend_setup.sql
```

4. পুরো SQL copy করো
5. SQL Editor-এ paste করো
6. Run চাপো

Success হলে tables, policies, functions, storage bucket সব তৈরি হবে।

---

# Part 4: Project URL এবং anon key copy

1. Supabase Dashboard → Project Settings → API
2. `Project URL` copy করো
3. `anon public` key copy করো

Important:
- `anon public` key frontend-এ রাখা normal
- `service_role` key কখনো frontend বা GitHub public repo-তে দিও না

---

# Part 5: Online HTML configure

এই file open করো:

```text
frontend/mess_calculator_supabase_online.html
```

Search করো:

```js
window.MESS_BACKEND_CONFIG = {
  url: "PASTE_SUPABASE_PROJECT_URL",
  anonKey: "PASTE_SUPABASE_ANON_KEY"
};
```

Replace করো:

```js
window.MESS_BACKEND_CONFIG = {
  url: "https://your-project-ref.supabase.co",
  anonKey: "your-anon-public-key"
};
```

Save করো।

---

# Part 6: Local test

সবচেয়ে সহজ test:

1. `frontend/mess_calculator_supabase_online.html` double click করে browser-এ open করো
2. Register tab এ যাও
3. Role: Moderator
4. Name, email/phone, password, mess name দাও
5. Register করো
6. Toast/message-এ Mess PIN দেখাবে
7. আরেক browser/incognito বা আরেক phone থেকে same file open করো
8. Register → Role: Member
9. Mess PIN দিয়ে join করো

এখন দুই user same Supabase database use করবে।

Note: `file://` থেকে অনেক feature কাজ করলেও hosting করলে ভালো।

---

# Part 7: Hosting / Deploy

## Option A: Netlify easiest

1. netlify.com এ login
2. Add new site → Deploy manually
3. `frontend/mess_calculator_supabase_online.html` rename করে `index.html` করো
4. File drag-drop করে deploy করো
5. Netlify link সবাইকে দাও

## Option B: GitHub Pages

1. GitHub repo create করো
2. `mess_calculator_supabase_online.html` কে `index.html` করে upload করো
3. Settings → Pages → Deploy from branch
4. Live URL সবাইকে দাও

## Option C: Vercel

1. vercel.com login
2. New Project
3. Repo import করো
4. Static app হিসেবে deploy হবে

---

# Part 8: App usage flow

## Moderator

1. Register as Moderator
2. Mess name দাও
3. App Mess PIN generate করবে
4. Members-দের PIN দাও
5. Bills/meal/bazar/payment update করো
6. Data auto cloud save হবে

## Member

1. Register as Member
2. Mess PIN দিয়ে join করো
3. নিজের summary দেখতে পারবে
4. Payment request submit করতে পারবে
5. Dispute/correction request দিতে পারবে
6. Main হিসাব edit করতে পারবে না

---

# Important security explanation

এই backend দুই layer-এ কাজ করে:

1. `mess_app_states` table: current frontend-এর পুরো app data JSON হিসেবে save হয়। শুধু moderator update করতে পারে।
2. `payment_requests` এবং `disputes`: member direct submit করতে পারে, কিন্তু approve/reject moderator only।

মানে member browser inspect করে edit করার try করলেও Supabase RLS backend-level security block করবে।

---

# Common problems and fixes

## Problem: `Registration failed: Email not confirmed`

Fix:
- Supabase → Authentication → Providers → Email → Confirm email OFF করো
- অথবা real email দিয়ে signup করে email inbox থেকে confirm করো

## Problem: `Supabase config missing`

Fix:
- HTML file-এ `PASTE_SUPABASE_PROJECT_URL` এবং `PASTE_SUPABASE_ANON_KEY` replace করো

## Problem: `Invalid mess code`

Fix:
- Moderator-er shown Mess PIN exactly copy করো
- PIN 8 character হবে

## Problem: Member sees data but moderator changes not showing

Fix:
- Page refresh করো
- Supabase → Database → Replication/Realtime setting check করো if needed
- `mess_app_states`, `payment_requests`, `disputes` table realtime enabled থাকলে best

## Problem: Payment proof upload fail

Fix:
- SQL file correctly run হয়েছে কিনা check করো
- Storage → Buckets → `payment-proofs` bucket আছে কিনা check করো
- File size 5MB-এর নিচে রাখো

---

# Optional: Realtime enable in Supabase Dashboard

যদি payment/request instantly update না হয়:

1. Supabase Dashboard → Database → Publications / Realtime
2. `supabase_realtime` publication এ tables add করো:
   - `mess_app_states`
   - `payment_requests`
   - `disputes`

অনেক Supabase project-এ default realtime configured থাকে, কিন্তু না থাকলে manually enable করো।

---

# Production checklist

Before public launch:

- Real email login use করা better
- Auth email confirmation ON করতে পারো
- Supabase database password safe রাখো
- `service_role` key কোথাও frontend-এ দিও না
- RLS enabled আছে কিনা verify করো
- SQL Editor থেকে test করো:

```sql
select * from public.messes;
select * from public.mess_members;
```

- Supabase Dashboard → Authentication → Users থেকে users check করো
- Supabase Dashboard → Table Editor থেকে data check করো

---

# Update existing HTML manually করতে চাইলে

Existing HTML file-এর `</body>` এর ঠিক আগে এই 3 part add করো:

```html
<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
<script>
  window.MESS_BACKEND_CONFIG = {
    url: "YOUR_SUPABASE_PROJECT_URL",
    anonKey: "YOUR_SUPABASE_ANON_KEY"
  };
</script>
<script src="supabase-backend-bridge.js"></script>
```

কিন্তু easiest হলো ready file use করা:

```text
frontend/mess_calculator_supabase_online.html
```

---

# Final note

এই setup দিয়ে তোমার app এখন localStorage-only না; Supabase cloud database-backed app হবে। Moderator-er change cloud-এ save হবে, member-ra same mess PIN দিয়ে login করলে same data দেখবে।
