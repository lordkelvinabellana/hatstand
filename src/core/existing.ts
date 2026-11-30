import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { Controller } from './controller.ts';
import { withFileLock, writeFileAtomic } from './files.ts';
import { assertId } from './profiles.ts';
import type { Profile } from './profiles.ts';
import type { ProfileStore } from './store.ts';

/**
 * The Claude the user already had, kept as one profile. Its folders are the user's own: Hatstand never creates,
 * moves, deletes or writes anything in them.
 */
export interface ExistingClaude {
  desktop: string;
  code: string;
}

// Its own file, so no settings save (or older version) can lose it, and it never leaves this computer.
const file = (root: string) => path.join(root, 'existing-claude.json');

/** The profile that keeps the user's own Claude; '' when none does. */
export async function readExisting(root: string): Promise<string> {
  try {
    const { profile } = JSON.parse(await fs.readFile(file(root), 'utf8'));
    assertId(profile);
    return profile;
  } catch {
    return '';
  }
}

/** Adds the Claude the user already has as a profile. Only one profile can keep it. */
export async function adoptExisting(
  root: string,
  controller: Controller,
  store: ProfileStore,
  input: unknown,
): Promise<Profile> {
  return withFileLock(file(root), async () => {
    if ((await controller.existingState((await store.load()).profiles)) !== 'available')
      throw new Error('There is no existing Claude to keep, or a profile already has it.');
    const profile = await store.create(input);
    try {
      await writeFileAtomic(file(root), JSON.stringify({ profile: profile.id }));
    } catch (error) {
      await store.remove(profile.id);
      throw error;
    }
    controller.existingProfile = profile.id;
    return profile;
  });
}
