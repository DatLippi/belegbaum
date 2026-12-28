'use strict';

/**
 * Environment variables that used to have a German name. Running installations still set the old one, so it keeps
 * working. The new name wins; an empty value counts as not set, because Docker Compose passes on unset variables as
 * empty strings.
 */
const OLD_NAMES = Object.freeze({
  BELEGBAUM_NOTICE: 'BELEGBAUM_HINWEIS',
  BELEGBAUM_BLOCKED_TEXT: 'BELEGBAUM_SPERRHINWEIS',
  BELEGBAUM_DUNNING_MAX: 'BELEGBAUM_MAHNLAUF_MAX',
  BELEGBAUM_DUNNING_SECONDS: 'BELEGBAUM_MAHNLAUF_SEKUNDEN',
  BELEGBAUM_UPDATE_ON_START: 'BELEGBAUM_UPDATE_BEIM_START',
});

/** Old German values of settings, per variable. */
const OLD_VALUES = Object.freeze({
  BELEGBAUM_LOG_IP: { gekuerzt: 'short', voll: 'full', aus: 'off' },
  BELEGBAUM_FEEDBACK: { intern: 'internal', aus: 'off' },
});

/**
 * Value of an environment variable under its current name, otherwise under its old one ('' if neither is set).
 * @param {string} name
 * @param {NodeJS.ProcessEnv} [env]
 */
function readEnv(name, env = process.env) {
  const value = env[name] || (OLD_NAMES[name] && env[OLD_NAMES[name]]) || '';
  const old = OLD_VALUES[name];
  const key = value.trim().toLowerCase();
  return old && Object.hasOwn(old, key) ? old[key] : value;
}

module.exports = { OLD_NAMES, OLD_VALUES, readEnv };
