// CLI: generate an invite code. Usage: npm run invite
import { createInvite } from '../src/auth.js';
console.log(`Invite code: ${createInvite(null)}`);
