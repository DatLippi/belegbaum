// Who reads feedback, and the public way to the project. No DOM here, so that the tests can load it.

/**
 * Issues of the project. A fixed address without parameters: it never carries anything from the installation (company, page,
 * text). GitHub asks for the version itself.
 */
export const PROJECT_ISSUES_URL = 'https://github.com/DatLippi/belegbaum/issues/new/choose';

/**
 * Text that says who reads the message: the name set by the operator, otherwise whoever runs the installation. An instance admin is not
 * necessarily that person (hosted instances), so there is no text of its own for them.
 * @param {{ recipient?: string }} feedback from `/api/instance`
 * @param {string} host
 * @returns {[key: string, params: Record<string, string>]}
 */
export function recipientText(feedback, host) {
  return feedback.recipient ? ['instance.feedback.to_name', { name: feedback.recipient }] : ['instance.feedback.to_operator', { host }];
}
