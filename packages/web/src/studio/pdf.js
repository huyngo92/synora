'use strict';
const {playwright}=require('../playwright');
const {renderPdf}=require('@synora-test/studio/pdf');
module.exports={renderPdf:html=>renderPdf(html,{playwright:playwright()})};
