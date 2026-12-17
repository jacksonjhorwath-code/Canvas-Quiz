# Canvas Quiz: All Questions on One Page

A Tampermonkey script for Canvas quizzes that show one question at a time. It puts every question on a single page so you can scroll through the whole quiz.

## What it does

- Shows every question on one page, numbered the same way Canvas numbers them.
- Adds a bar at the top with a button for each question. Green means answered, an orange dot means flagged, and red means the answer didn't save.
- Saves each answer as you go, the same way Canvas does. Typed answers save a moment after you stop typing.
- Lets you flag questions and submit the quiz from the top bar.
- Lets you switch back with **Back to Canvas view**. The script remembers your choice for each quiz.

## What it doesn't do

- **Quizzes that lock questions after you answer them.** That's your instructor's setting, so the script stays off on those quizzes.
- **New Quizzes.** These run inside a separate app, so the script only works on Classic Quizzes. If a quiz address looks like `.../courses/123/quizzes/456/take`, it's a Classic Quiz.
- **File-upload questions.** Each one links back to Canvas's own page so you can answer it there.
- **Essay formatting.** Essays get a plain text box. For bold text, lists or images, switch back to Canvas's view.

Quizzes that already show every question on one page are left alone unless you click **Show all questions on one page**.

## Install

1. Install the Tampermonkey extension for your browser from [tampermonkey.net](https://www.tampermonkey.net/).
2. **Chrome or Edge only:** open the extensions page (`chrome://extensions`), click **Details** under Tampermonkey, and turn on **Allow User Scripts**. On older versions, turn on **Developer mode** in the top-right corner of that page instead.
3. Open this link: [canvas-quiz-one-page.user.js](https://raw.githubusercontent.com/jacksonjhorwath-code/Canvas-Quiz/main/canvas-quiz-one-page.user.js). Tampermonkey opens an install page. Click **Install**.
4. Open a quiz on Canvas. The one-page view loads on its own.

Tampermonkey checks this repo for updates, so changes pushed here reach your browser automatically.

## Which Canvas sites it runs on

`canvas.umn.edu` and any `*.instructure.com` Canvas site. To add another school's Canvas, add a line like this to the header at the top of the script:

```
// @match        https://canvas.yourschool.edu/courses/*/quizzes/*/take*
```

## How it works

Canvas has an official API for students taking a quiz. It lets them load their quiz questions and save answers ([Canvas docs](https://canvas.instructure.com/doc/api/quiz_submission_questions.html)). The script uses that API with your normal Canvas login. It sends nothing anywhere except to Canvas.
