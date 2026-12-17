# Shaadi Seating Solver — 3-Minute Competition Demo Script

**Target Duration:** 2 minutes 50 seconds (max 3:00)  
**Setup Before Recording:** Start backend (`uvicorn app.main:app --port 8000`) and frontend (`npm run dev -- --port 5173`), ensure a clean state (`Switch / Reset` if a prior plan is cached), and open `http://127.0.0.1:5173`.

---

### 0:00–0:25 — Problem & Product Introduction (Organizer Dashboard)
- **Visual:** Start on **Organizer Dashboard** onboarding screen (`Solver API Online` visible in sidebar).
- **Script:** *"At North Indian winter weddings in December and January, outdoor shamiana receptions mix heated mandap enclosures with cold open-air perimeter tables. Planners spend hours balancing elderly warmth, wheelchair slots, and family conflicts—only for 10 late RSVPs and 5 cancellations to blow up the entire chart right before the event. Shaadi Seating Solver solves both problems using OR-Tools CP-SAT, an independent constraint validator, and AWS-backed versioned storage."*
- **Action:** Click **Load & Optimize Sample Wedding**. Wait ~1 second for Plan `v1` (`48` guests, `6` tables) to appear.

### 0:25–0:55 — Winter-Aware Zones & Accessibility Constraints (Venue & Tables)
- **Visual:** Switch to **Venue & Tables**, click **Validate Venue & Capacity**.
- **Script:** *"Our model treats venue zones thermally: 28 warm/sheltered seats and 8 VIP stage seats versus 8 cold draught perimeter seats, plus explicit wheelchair slot caps—6 accessible slots across 3 tables—never silently relaxed."*

### 0:55–1:25 — Interactive Seating Generation & Table Rationale (Seating Chart + Optimization Results)
- **Visual:** Open **Seating Chart**, point out the *Illustrative Seating Layout* legend, click table `T1` to open the **Table Inspector**, then briefly show **Optimization Results**.
- **Script:** *"Every assignment in the seating chart explains itself—showing why elderly and wheelchair guests are anchored in heated accessible tables while incompatible pairs are strictly separated. On Optimization Results, an independent validator decoupled from OR-Tools verifies zero hard violations and surfaces any minor soft trade-offs transparently."*

### 1:25–2:25 — Flagship Moment: RSVP Changes & Minimal-Disruption Comparison (RSVP Reoptimization)
- **Visual:** Open **RSVP Reoptimization** (`v1`). Click **Stage Demo RSVP Burst (+10 New Guests, -5 Cancellations)**, leave baseline comparison checked, and click **Reoptimize Plan (Minimize Guest Movement)**.
- **Script:** *"Now for the flagship workflow: 10 guests arrive late and 5 cancel. Our two-stage lexicographic CP-SAT solver minimizes movement of already-seated guests first, then optimizes winter comfort within that disruption bound. Compare the live outputs on `v1 -> v2`: minimal-perturbation moves **zero** existing guests across just 3 tables in under 70 milliseconds, whereas stateless unconstrained reoptimization on the exact same updated roster reshuffles 8 existing guests—and in our reproducible 400-guest benchmark, movement drops from **313** displaced guests to **1**, a **99.68%** reduction. Below, every guest transition has a verified explanation, and affected tables highlight directly in the chart."*

### 2:25–2:50 — Exports & AWS Architecture Close (Export Plan + Wrap)
- **Visual:** Open **Export Plan**, click **Export & Download CSV** and **Export & Download JSON**.
- **Script:** *"Organizers export venue-ready CSV and JSON rosters immediately. Behind the scenes, the backend integrates DynamoDB optimistic version locking and private AES-256 S3 uploads/presigned downloads—fully tested locally and ready to point at live AWS tables and buckets with zero code changes. Thank you."*
