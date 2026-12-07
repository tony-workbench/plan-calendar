// The guided tour of the live demo: two sentences, each followed by one tap on the card's main button.
// After each step one narrated line plays: the clip voice/<after>.mp3 (ElevenLabs).

export const STEPS = [
  { say: 'Tomorrow after 7 pm, an hour to write the plan and half an hour to read', after: 'tour-ask' },
  { tap: true, after: 'tour-add' },
  { say: 'Push my grocery run to the afternoon', after: 'tour-move' },
  { tap: true, after: 'tour-moved' },
];
