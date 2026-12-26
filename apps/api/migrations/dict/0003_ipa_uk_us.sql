-- Store distinct US IPA alongside UK IPA (`ipa`) so UK/US accents stay accurate
-- even when upstream Free Dictionary API omits phonetics text.
ALTER TABLE en_vi_dict
ADD COLUMN ipa_us TEXT;
