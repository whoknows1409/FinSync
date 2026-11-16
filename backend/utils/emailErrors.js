// backend/utils/emailErrors.js

// Works out why SendGrid refused to send an email.
//
// `summary` is written for whoever runs the app and says what to fix.
// `unavailable` is true when sending will keep failing until the SendGrid
// account or configuration is fixed, so asking the user to "try again" is wrong.
function describeSendGridFailure(error) {
  const status = error?.code ?? error?.response?.statusCode ?? null;
  const reason = error?.response?.body?.errors?.[0]?.message || error?.message || 'Unknown error';

  // Sent with HTTP 401, the same status as a bad API key, so check the text first
  if (/maximum credits exceeded/i.test(reason)) {
    return {
      unavailable: true,
      summary:
        `SendGrid refused the email: "${reason}". The SendGrid account has no sending credits left ` +
        '(daily free allowance used up, free trial ended, or a billing problem). ' +
        'No email can be sent until this is resolved in the SendGrid dashboard.',
    };
  }

  if (status === 401) {
    return {
      unavailable: true,
      summary: `SendGrid rejected the API key (HTTP 401: ${reason}). Check SENDGRID_API_KEY.`,
    };
  }

  if (status === 403) {
    return {
      unavailable: true,
      summary:
        `SendGrid refused the sender (HTTP 403: ${reason}). ` +
        'Verify the EMAIL_FROM address or its domain in SendGrid.',
    };
  }

  return {
    unavailable: false,
    summary: `SendGrid could not send the email (HTTP ${status ?? 'unknown'}: ${reason}).`,
  };
}

module.exports = { describeSendGridFailure };
