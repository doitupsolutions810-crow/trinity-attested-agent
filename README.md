# Trinity Attested Agent

Governed sense-making with value-causal witnesses. A synthesis is not promoted until a human (or quorum) signs an attestation bound to chamber evidence.

## Run

```bash
cd backend && npm install && MOCK=1 npm run dev
curl -X POST localhost:4204/api/chamber/run -H 'content-type: application/json' -d '{"topic":"PBFT value-causal completeness"}'
curl -X POST localhost:4204/api/attest -H 'content-type: application/json' -d '{"chamberId":"...","signer":"brandon"}'
```

## Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/api/chamber/run` | Draft unsigned chamber |
| POST | `/api/attest` | Sign and promote |
| POST | `/api/quorum/open` | Multi-signer quorum |
| POST | `/api/next-refines` | Tighten attested claim |
| POST | `/api/refute` | Attach refutation |
| GET | `/api/attested` | Attested programs |
| GET | `/api/ledger` | Witness events |
