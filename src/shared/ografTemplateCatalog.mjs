// Shared OGraf manifest metadata, with no renderer or Node-specific imports.
export const storyOgrafTemplates = Object.freeze([
  {
    "$schema": "https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json",
    "id": "madar.person.v1",
    "name": "اسم وصفة",
    "version": "1.0.0",
    "main": "person.mjs",
    "supportsRealTime": true,
    "supportsNonRealTime": false,
    "stepCount": 1,
    "schema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string",
          "title": "الاسم",
          "minLength": 1,
          "maxLength": 26,
          "gddType": "single-line"
        },
        "subtitle": {
          "type": "string",
          "title": "الصفة",
          "minLength": 1,
          "maxLength": 17,
          "gddType": "single-line"
        }
      },
      "required": [
        "title",
        "subtitle"
      ],
      "additionalProperties": false
    }
  },
  {
    "$schema": "https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json",
    "id": "madar.place.v1",
    "name": "المكان",
    "version": "1.0.0",
    "main": "place.mjs",
    "supportsRealTime": true,
    "supportsNonRealTime": false,
    "stepCount": 1,
    "schema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string",
          "title": "المكان",
          "minLength": 1,
          "maxLength": 26,
          "gddType": "single-line"
        },
        "subtitle": {
          "type": "string",
          "title": "الوصف",
          "minLength": 1,
          "maxLength": 17,
          "gddType": "single-line"
        }
      },
      "required": [
        "title",
        "subtitle"
      ],
      "additionalProperties": false
    }
  },
  {
    "$schema": "https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json",
    "id": "madar.intro.v1",
    "name": "مقدمة التقرير",
    "version": "1.0.0",
    "main": "intro.mjs",
    "supportsRealTime": true,
    "supportsNonRealTime": false,
    "stepCount": 1,
    "schema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string",
          "title": "عنوان التقرير",
          "minLength": 1,
          "maxLength": 26,
          "gddType": "single-line"
        },
        "subtitle": {
          "type": "string",
          "title": "العنوان الفرعي",
          "minLength": 1,
          "maxLength": 17,
          "gddType": "single-line"
        }
      },
      "required": [
        "title",
        "subtitle"
      ],
      "additionalProperties": false
    }
  },
  {
    "$schema": "https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json",
    "id": "madar.notice.v1",
    "name": "تنويه",
    "version": "1.0.0",
    "main": "notice.mjs",
    "supportsRealTime": true,
    "supportsNonRealTime": false,
    "stepCount": 1,
    "schema": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string",
          "title": "عنوان التنويه",
          "minLength": 1,
          "maxLength": 26,
          "gddType": "single-line"
        },
        "subtitle": {
          "type": "string",
          "title": "معلومة إضافية",
          "minLength": 1,
          "maxLength": 17,
          "gddType": "single-line"
        }
      },
      "required": [
        "title",
        "subtitle"
      ],
      "additionalProperties": false
    }
  }
]);
