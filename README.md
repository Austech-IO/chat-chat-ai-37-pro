# Austech AI — Qwen-Gemini Hybrid Platform

Enterprise-grade AI execution workspace combining Google Gemini multimodal inference with Alibaba Qwen reasoning capabilities.

## 🚀 Deploying to Vercel

This repository is optimized for one-click deployment on [Vercel](https://vercel.com).

### 1. Instant Import
1. Import your GitHub repository into Vercel.
2. Vercel automatically detects the **Vite** framework preset with:
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
   - **Install Command**: `npm install`

### 2. Environment Variables
Add the following environment variables in the Vercel Project Settings (**Settings > Environment Variables**):

| Variable | Description | Example / Default |
| :--- | :--- | :--- |
| `VITE_SUPABASE_URL` | Your Supabase project URL | `https://xyzcompany.supabase.co` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Supabase anon public key | `eyJhbGci...` |
| `VITE_APP_URL` | Canonical deployment URL | `https://your-project.vercel.app` |
| `OPENROUTER_API_KEY` | *(Optional)* Default OpenRouter server key | `sk-or-v1-...` |

*Note: If `VITE_SUPABASE_URL` is omitted, resilient client fallbacks prevent build or boot crashes and allow seamless preview navigation.*

### 3. SPA Routing & Caching
The pre-configured `vercel.json` provides:
- **Clean SPA Rewrites**: All deep routes (`/dashboard/*`, `/auth`, `/dashboard/agents`, `/dashboard/knowledge`, `/dashboard/admin`, etc.) route smoothly to `/index.html`.
- **Cache Optimization**: Immutable 1-year caching for fingerprinted assets in `/assets/`, stale-while-revalidate for images/fonts, and no-cache revalidation for `index.html`.
- **Security Headers**: Enforced `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `X-XSS-Protection`, and `Referrer-Policy`.

## 🛠️ Local Development
```bash
npm install
npm run dev
```
Runs the development server at `http://localhost:3000`.

## 📦 Build Verification
```bash
npm run build
```
Generates production-optimized chunks in `dist/`.
