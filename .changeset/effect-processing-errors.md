---
'effector-refetch': minor
---

Queries and mutations backed by typed effects now include `ValidationError` for contracts and validators and `MappingError` for parameter and result mappers. This also applies to factory methods. Narrow these errors before reading domain-specific fields in `mapError` or on public failures. Retry filters and query fallbacks can receive validation errors. The underlying effect keeps its declared error type.
