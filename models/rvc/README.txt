ដាក់ file ម៉ូដែល RVC ONNX (.onnx) នៅក្នុងថតនេះ ដើម្បីឱ្យ Joko Pro ប្តូរសំឡេងតួអង្គដោយស្វ័យប្រវត្តិ៖

ឈ្មោះ file ដែលត្រូវដាក់ (តាមតួអង្គក្នុង SRT)៖
- male.onnx        -> (ប្រុស) / (តួឯកប្រុស)
- female.onnx      -> (ស្រី) / (តួឯកស្រី)
- boy.onnx         -> (ក្មេងប្រុស)
- girl.onnx        -> (ក្មេងស្រី)
- old_man.onnx     -> (ប្រុសចាស់) / (តាចាស់) / (បុរសចំណាស់)
- old_woman.onnx   -> (ស្រីចាស់) / (យាយចាស់) / (ស្ត្រីចំណាស់)
- sub_male.onnx    -> (តួរងប្រុស)
- sub_female.onnx  -> (តួរងស្រី)

ចំណាំ៖ បើតួអង្គណាមួយមិនទាន់មាន file .onnx ឬមិនទាន់ដំឡើង tts-with-rvc-onnx / rvc-onnx ទេ កម្មវិធីនឹងប្រើ Edge-TTS Pitch + FFmpeg Formant ដោយស្វ័យប្រវត្តិ (មិន Error ឡើយ)។

