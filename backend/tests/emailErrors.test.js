const { describeSendGridFailure } = require('../utils/emailErrors');

// Shaped like the errors @sendgrid/mail throws
const sendGridError = (code, message) => ({
  code,
  message: code === 401 ? 'Unauthorized' : 'Error',
  response: { statusCode: code, body: { errors: [{ message, field: null, help: null }] } },
});

describe('describeSendGridFailure', () => {
  test('out of credits is reported as such, not as a bad API key', () => {
    const failure = describeSendGridFailure(sendGridError(401, 'Maximum credits exceeded'));

    expect(failure.unavailable).toBe(true);
    expect(failure.summary).toContain('Maximum credits exceeded');
    expect(failure.summary).toContain('no sending credits left');
    expect(failure.summary).not.toContain('API key');
  });

  test('a rejected API key', () => {
    const failure = describeSendGridFailure(sendGridError(401, 'The provided authorization grant is invalid, expired, or revoked'));
    expect(failure.unavailable).toBe(true);
    expect(failure.summary).toContain('SENDGRID_API_KEY');
  });

  test('an unverified sender', () => {
    const failure = describeSendGridFailure(sendGridError(403, 'The from address does not match a verified Sender Identity.'));
    expect(failure.unavailable).toBe(true);
    expect(failure.summary).toContain('EMAIL_FROM');
  });

  test('a temporary problem is worth retrying', () => {
    expect(describeSendGridFailure(sendGridError(503, 'Service unavailable')).unavailable).toBe(false);
    expect(describeSendGridFailure(new Error('socket hang up'))).toEqual({
      unavailable: false,
      summary: 'SendGrid could not send the email (HTTP unknown: socket hang up).',
    });
  });

  test('copes with nothing useful to go on', () => {
    expect(describeSendGridFailure(undefined).unavailable).toBe(false);
    expect(describeSendGridFailure({}).summary).toContain('Unknown error');
  });
});
