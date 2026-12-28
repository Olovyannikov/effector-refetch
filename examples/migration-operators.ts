import { createBarrier, applyBarrier, timeout as limit } from 'effector-refetch';
import { query, $unauthorized } from './migration-model.js';

const auth = createBarrier({ active: $unauthorized });
applyBarrier(query, auth);
limit(query, 5000);
