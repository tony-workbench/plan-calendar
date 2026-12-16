// The guided tour of the live demo: two sentences, each followed by one tap on the card's main button.
// After each step one narrated line plays: the clip voice/<after>.mp3 (ElevenLabs), with its words as a caption.

export const STEPS = [
  { say: 'Tomorrow after 7 pm, an hour to write the plan and half an hour to read', after: 'tour-ask',
    caption: 'One sentence, two things. The card shows tomorrow as it is, and where each new thing would go. Nothing is added yet.' },
  { tap: true, after: 'tour-add',
    caption: 'One tap adds them. Each one says whether it made it.' },
  { say: 'Push my grocery run to the afternoon', after: 'tour-move',
    caption: 'Now something already on my calendar. Each one shows its new time, and the time it was.' },
  { tap: true, after: 'tour-moved',
    caption: 'Moved. Now try a sentence of your own.' },
];
