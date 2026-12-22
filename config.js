// Workshop portal settings. The Firebase values are public by design:
// access is controlled by firestore.rules, not by hiding these.
// Use a NEW Firebase project, not the attendance project. See SETUP.md.
export default {
  firebase: {
    apiKey: "PASTE_API_KEY",
    authDomain: "PASTE_PROJECT_ID.firebaseapp.com",
    projectId: "PASTE_PROJECT_ID",
    appId: "PASTE_APP_ID"
  },
  // Web app URL from mailer/Code.gs (ends in /exec). Blank = portal works, but no emails are sent.
  mailerUrl: "",
  contactEmail: "fogunmok@tnstate.edu"
};
